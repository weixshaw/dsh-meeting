/**
 * The shared engine state store, its poller, its socket and the record controls.
 *
 * Every view and hook reads the same snapshot through `useEngineState`; the
 * poller and the `/ingest` socket are owned here so nothing else touches them.
 *
 * React and the engine API come from the page entry; everything else is
 * imported. The factory runs once per bundle evaluation, so HMR reloads it whole.
 */
import { buildTurns } from '../../engine/meeting-turns.js'
import { fullCaptionsStale } from './caption-cache.js'

/** @param {{React, WS_ORIGIN, engineRequest, getEngineToken, postControl}} deps */
export function createTransport({ React, WS_ORIGIN, engineRequest, getEngineToken, postControl }) {
  const scrollOptions = block => {
    const media = typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia : null
    const reduce = media && media('(prefers-reduced-motion: reduce)').matches
    return { block, behavior: reduce ? 'auto' : 'smooth' }
  }

  const engineStore = {
    state: { status: 'offline', captions: [], count: 0 },
    listeners: new Set(),
    started: false,
    closed: false,
    inFlight: false,
    pendingRefresh: false,
    timer: null,
    refreshTimer: null,
    reconnectTimer: null,
    socket: null,
    session: 0,
    snapshot: '',
    fullDir: null,
    fullCaptions: [],
  }

  const engineSnapshot = () => {
    if (!engineStore.captureError && !engineStore.remoteSilent) return engineStore.state
    return {
      ...engineStore.state,
      ...(engineStore.captureError ? { captureError: engineStore.captureError } : {}),
      ...(engineStore.remoteSilent ? { remoteSilent: true } : {}),
    }
  }

  const engineNotify = () => {
    const value = engineSnapshot()
    for (const listener of engineStore.listeners) {
      try {
        listener(value)
      } catch {}
    }
  }

  const mergeCaptions = (fresh, full) => {
    if (!Array.isArray(full) || full.length === 0) return fresh
    if (!Array.isArray(fresh) || fresh.length === 0) return full
    const merged = new Map(full.map(caption => [caption.id, caption]))
    for (const caption of fresh) merged.set(caption.id, caption)
    return [...merged.values()]
  }

  const engineFetch = async () => {
    if (engineStore.inFlight) return
    engineStore.inFlight = true
    try {
      const response = await engineRequest('/state', {
        cache: 'no-store',
        // A hung request must not latch `inFlight` forever and stop the poll.
        signal: AbortSignal.timeout(4000),
      })
      if (!response.ok) return
      const value = await response.json()
      if (fullCaptionsStale(engineStore.state, value)) {
        engineStore.fullDir = null
        engineStore.fullCaptions = []
      }
      if (engineStore.fullDir && value.dir !== engineStore.fullDir) {
        engineStore.fullDir = null
        engineStore.fullCaptions = []
      }
      if (engineStore.state.status === 'recording' && value.status !== 'recording') {
        engineStore.fullDir = null
        engineStore.fullCaptions = []
      }
      const recorded = value.countTotal ?? value.count ?? 0
      const missing = Boolean(value.dir && recorded > (value.captions || []).length)
      if (missing) {
        const cached = engineStore.fullDir === value.dir && engineStore.fullCaptions.length > 0
        if (!cached) {
          const id = String(value.dir).split(/[\\/]/).pop()
          try {
            const detail = await (
              await engineRequest(`/meetings/${encodeURIComponent(id)}`, {
                cache: 'no-store',
              })
            ).json()
            if (Array.isArray(detail.captions)) {
              engineStore.fullDir = value.dir
              engineStore.fullCaptions = detail.captions
            }
          } catch {}
        }
        if (engineStore.fullDir === value.dir && engineStore.fullCaptions.length > 0) {
          // Fetch details only on entry or invalidation. New captions and
          // their updates arrive in the fresh tail and merge incrementally.
          value.captions = mergeCaptions(value.captions, engineStore.fullCaptions)
          engineStore.fullCaptions = value.captions
          if (Array.isArray(value.turns)) value.turns = buildTurns(value.captions)
        }
      }
      const snapshot = JSON.stringify(value)
      if (snapshot === engineStore.snapshot) return
      engineStore.snapshot = snapshot
      engineStore.state = value
    } catch {
      if (engineStore.state.status !== 'offline') {
        engineStore.snapshot = ''
        engineStore.state = { status: 'offline', captions: [], count: 0 }
      }
    } finally {
      engineStore.inFlight = false
      if (engineStore.pendingRefresh && !engineStore.closed) {
        engineStore.pendingRefresh = false
        queueMicrotask(() => void engineFetch())
      }
    }
    engineNotify()
  }

  const engineRefreshSoon = () => {
    if (engineStore.refreshTimer) return
    engineStore.refreshTimer = setTimeout(() => {
      engineStore.refreshTimer = null
      if (engineStore.inFlight) engineStore.pendingRefresh = true
      else void engineFetch()
    }, 250)
  }

  const engineConnect = () => {
    if (engineStore.closed) return
    const SocketImpl = globalThis.WebSocket
    if (!SocketImpl) return
    const session = engineStore.session
    void getEngineToken()
      .then(token => {
        if (engineStore.closed || engineStore.session !== session) return
        let socket
        try {
          socket = new SocketImpl(`${WS_ORIGIN}/ingest?token=${encodeURIComponent(token)}`)
        } catch {
          engineStore.reconnectTimer = setTimeout(engineConnect, 2000)
          return
        }
        engineStore.socket = socket
        socket.addEventListener('message', event => {
          try {
            const message = JSON.parse(String(event.data))
            if (message && (message.type === 'translations' || message.type === 'ai')) {
              engineStore.fullDir = null
              engineStore.fullCaptions = []
            }
            if (
              message &&
              (message.type === 'caption' ||
                message.type === 'status' ||
                message.type === 'translations' ||
                message.type === 'ai' ||
                message.type === 'minutes' ||
                message.type === 'speakers' ||
                message.type === 'voiceprints' ||
                message.type === 'diarization' ||
                message.type === 'retranslate' ||
                message.type === 'qa' ||
                message.type === 'notes')
            ) {
              engineRefreshSoon()
            }
          } catch {}
        })
        socket.addEventListener('error', () => {
          try {
            socket.close()
          } catch {}
        })
        socket.addEventListener('close', () => {
          if (engineStore.socket === socket) engineStore.socket = null
          if (!engineStore.closed && engineStore.session === session) {
            engineStore.reconnectTimer = setTimeout(engineConnect, 2000)
          }
        })
      })
      .catch(() => {
        if (!engineStore.closed && engineStore.session === session) {
          engineStore.reconnectTimer = setTimeout(engineConnect, 2000)
        }
      })
  }

  const engineStart = () => {
    if (engineStore.started) return
    engineStore.started = true
    engineStore.closed = false
    engineStore.session += 1
    void engineFetch()
    engineStore.timer = setInterval(() => void engineFetch(), 5000)
    engineConnect()
  }

  const engineStop = () => {
    engineStore.started = false
    engineStore.closed = true
    engineStore.session += 1
    if (engineStore.timer) clearInterval(engineStore.timer)
    engineStore.timer = null
    if (engineStore.refreshTimer) clearTimeout(engineStore.refreshTimer)
    engineStore.refreshTimer = null
    engineStore.pendingRefresh = false
    if (engineStore.reconnectTimer) clearTimeout(engineStore.reconnectTimer)
    engineStore.reconnectTimer = null
    try {
      engineStore.socket && engineStore.socket.close()
    } catch {}
    engineStore.socket = null
  }

  const engineSubscribe = listener => {
    engineStore.listeners.add(listener)
    engineStart()
    listener(engineSnapshot())
    return () => {
      engineStore.listeners.delete(listener)
      if (engineStore.listeners.size === 0) engineStop()
    }
  }

  function useEngineState() {
    const [state, setState] = React.useState(engineStore.state)
    React.useEffect(() => engineSubscribe(setState), [])
    return state
  }

  function control(action) {
    void postControl(`/${action}`)
  }

  return { control, engineNotify, engineRefreshSoon, engineStore, scrollOptions, useEngineState }
}
