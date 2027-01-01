// The loader identifies this browser module by its package name, so the id must
// equal package.json's name; a mismatch leaves the sidebar entry unloadable.
// HMR invalidates the old factory before it re-evaluates this bundle, so the
// registration below must run again on every evaluation and must not be guarded.
//
// The file is layered, top to bottom:
//   i18n      — the zh/en/ja dictionary, its style constants and small helpers
//   transport — the shared /state store, its poller, its socket, the microphone
//   page      — MeetingPage: state, derived data, effects, actions, view
//   wiring    — the slot and locale registrations at the very bottom
//
// Contract with the engine, which listens on 127.0.0.1:41871 (PORT): a JSON
// /state snapshot every 5 s plus a WebSocket push on /ingest that only triggers
// an early refresh, so the page never depends on the socket being up. Every
// other call goes out over fetch; the engine owns all meeting files on disk.
//
// The look is editorial: a serif for headings, the host's UI font for body
// copy, theme tokens only, and one pulse on the recording dot. Every style
// value lives in ./client/design.js so the views below share one vocabulary.
import { DEFAULT_ENGINE_PORT, ENGINE_HOST } from '../lib/contracts.js'
import { buildTurns } from '../engine/meeting-turns.js'
import { createEngineApi } from './client/api.js'
import {
  LANGS,
  LANG_TAGS,
  NAME_LIST_ID,
  displayText,
  domKey,
  fmtElapsed,
  fmtTime,
  meetingDateLabel,
  meetingFallbackTitle,
  stripAnchors,
  uiLocale,
} from './client/format.js'
import { DICT, tr } from './client/i18n.js'
import { initialClientSettings } from './client/initial-settings.js'
import { createTextView, pendingAnnotations } from './client/text-view.js'
import { facetsOf, hasLibraryFilter, meetingTitleOf, parseTags, toggleTag } from './client/metadata.js'
import { CAPTURE_WORKLET_SOURCE } from './client/capture-worklet.js'
import { captureBlocker, captureSources } from './client/sources.js'
import { turnParagraphs } from './client/paragraphs.js'
import {
  PASTE_IMAGE_TYPES,
  insertAtSelection,
  noteImageEntries,
  timestampedImageMarkdown,
  timestampedNote,
} from './client/notes-images.js'
import { noticeExpired, noticeSignature, noticeTtl } from './client/notice-policy.js'
import { statusReason, reasonText } from './client/reasons.js'
import { createResampler } from './client/resampler.js'
import { fullCaptionsStale } from './client/caption-cache.js'
import {
  captionSpeakerLabel,
  hasVoiceprintFor,
  parseSpeakerRef,
  sourceOfCaption,
  speakerKeyOf,
  speakerRefLabel,
} from './client/speakers.js'
import { speakerNumber, speakerOrdinals } from '../lib/speaker-labels.js'
import { captionAtTime, createPlayback, PLAYBACK_RATES } from './client/playback.js'
import { createQuickControls } from './client/quick-controls.js'
import { nextTranslationTargets } from './client/translation-toggle.js'
import * as design from './client/design.js'
import { ACCENT, PULSE_ID, PAGE_CLASS, CSS, field, textarea, fieldRow } from './client/design.js'

window.__ModuleLoader__.load({
  id: 'dsh-meeting-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PORT = DEFAULT_ENGINE_PORT
    const HTTP_ORIGIN = `http://${ENGINE_HOST}:${PORT}`
    const WS_ORIGIN = `ws://${ENGINE_HOST}:${PORT}`
    const NS = 'meeting'
    let hostCtx = null
    const {
      T: T,
      COLORS: COLORS,
      SERIF: SERIF,
      type: type,
      mono: mono,
      space: space,
      radius: radius,
      optionStyle: optionStyle,
      disabledStyle: disabledStyle,
    } = design
    const { skippedReason, translationLines, highlightMatches, renderCaptionText, renderMarkdown } = createTextView({
      h,
      LANGS,
      LANG_TAGS,
      domKey,
      stripAnchors,
      theme: COLORS,
      type: type,
      serif: SERIF,
    })
    const memo = component => (React.memo ? React.memo(component) : component)
    const {
      getJson,
      postAction,
      postJson,
      postControl,
      request: engineRequest,
      getToken: getEngineToken,
      searchMeetings,
      patchMeetingInfo,
      testRecognition,
      exportMeeting,
    } = createEngineApi()
    function useNoticeLifecycle(entries, onScreenId) {
      const [hidden, setHidden] = React.useState({})
      const [, tick] = React.useState(0)
      const seen = React.useRef(null)
      const present = React.useRef(null)
      if (!seen.current) seen.current = new Map()
      if (!present.current) present.current = new Set()
      const now = Date.now()
      const visible = []
      const current = new Set()
      let expiring = false
      for (const entry of entries) {
        if (entry.meetingId && entry.meetingId !== onScreenId) continue
        current.add(entry.key)
        const signature = noticeSignature(entry)
        const previous = seen.current.get(entry.key)
        if (!previous || previous.signature !== signature) seen.current.set(entry.key, { signature, at: now })
        const at = seen.current.get(entry.key).at
        if (hidden[entry.key] === signature) continue
        if (noticeExpired(entry, at, now)) continue
        if (noticeTtl(entry) > 0) expiring = true
        visible.push(entry)
      }
      for (const key of present.current) if (!current.has(key)) seen.current.delete(key)
      present.current = current
      React.useEffect(() => {
        if (!expiring) return undefined
        const id = setInterval(() => tick(value => value + 1), 500)
        return () => clearInterval(id)
      }, [expiring])
      const dismiss = React.useCallback(entry => {
        const signature = noticeSignature(entry)
        setHidden(previous => ({ ...previous, [entry.key]: signature }))
      }, [])
      return { notices: visible, dismiss }
    }
    const meetingKeyOf = dir => {
      if (!dir) return null
      const parts = String(dir).split(/[\\/]/).filter(Boolean)
      const last = parts[parts.length - 1]
      return last === 'recut' && parts.length > 1 ? `${parts[parts.length - 2]}/recut` : last
    }
    let noticeSerial = 0
    const eventNotice = (key, text, tone, options = {}) => ({
      key,
      text,
      tone,
      meetingId: options.meetingId ?? null,
      signature: `e${++noticeSerial}`,
      title: options.title,
      actions: options.actions,
      ttl: options.ttl,
    })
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
    const MIC_MODES = {
      clean: { echoCancellation: true, noiseSuppression: false, autoGainControl: true },
      raw: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      call: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    }
    const micConstraints = (mode, deviceId) => ({
      audio: {
        channelCount: 1,
        sampleRate: { ideal: 48000 },
        ...(MIC_MODES[mode] ?? MIC_MODES.clean),
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    })
    const openMicrophone = async (mode, deviceId) => {
      try {
        return await navigator.mediaDevices.getUserMedia(micConstraints(mode, deviceId))
      } catch (error) {
        const gone = error && (error.name === 'OverconstrainedError' || error.name === 'NotFoundError')
        if (!deviceId || !gone) throw error
        console.warn('[dsh-meeting] the saved microphone is unavailable, using the system default')
        return navigator.mediaDevices.getUserMedia(micConstraints(mode, ''))
      }
    }
    function useMicrophone(recording) {
      React.useEffect(() => {
        if (!recording) {
          if (engineStore.captureError || engineStore.remoteSilent) {
            engineStore.captureError = null
            engineStore.remoteSilent = false
            engineNotify()
          }
          return undefined
        }
        if (engineStore.captureError || engineStore.remoteSilent) {
          engineStore.captureError = null
          engineStore.remoteSilent = false
          engineNotify()
        }
        let stream = null
        let audio = null
        let node = null
        let gain = null
        let socket = null
        let disposed = false
        let reconnectTimer = null
        let statsTimer = null
        const queue = []
        let queued = 0
        let carry = new Int16Array(0)
        let tracked = false
        let channels = 1
        let sentSamples = 0
        let droppedSamples = 0
        let reconnects = 0
        let keepAlive = null
        let keepAliveGain = null
        let silentSource = null
        let micLabel = ''
        let peak = 0
        let remotePeak = 0
        let remoteDropped = 0
        let silentReports = 0
        let lastDropStatsAt = 0
        let detachAudio = null
        const remoteAudioState = engineStore.state.remoteAudio
        const remoteReady =
          remoteAudioState == null ? Boolean(engineStore.state.remoteAudioPort) : remoteAudioState.status === 'ready'
        const plan = captureSources({
          micEnabled: engineStore.state.micEnabled,
          remoteMeeting: engineStore.state.remoteMeeting,
          remoteReady,
        })
        const micEnabled = plan.mic
        const remotePort = plan.remote ? engineStore.state.remoteAudioPort : null
        let remoteSocket = null
        let remoteTimer = null
        const MAX_QUEUED = 16000 * 20
        const FLUSH_SAMPLES = 640
        const maxQueuedValues = () => MAX_QUEUED * channels
        const flushValues = () => FLUSH_SAMPLES * channels
        const flush = () => {
          if (!socket || socket.readyState !== 1) return
          while (queue.length > 0) {
            const chunk = queue.shift()
            queued -= chunk.length
            try {
              socket.send(chunk.buffer)
              sentSamples += chunk.length / channels
            } catch {
              return
            }
          }
        }
        const sendStats = () => {
          if (!socket || socket.readyState !== 1 || !audio) return
          const payload = {
            type: 'stats',
            sent: sentSamples / 16000,
            dropped: droppedSamples / 16000,
            reconnects,
            queued: queued / channels / 16000,
            state: audio.state,
            hidden: document.hidden,
            focused: document.hasFocus(),
            // What the capture actually costs, so a silent quality problem is
            // visible in the engine log instead of only in the WAV: the device and
            // the graph rate, plus the loudest sample since the last frame.
            mic: micLabel,
            rate: audio.sampleRate,
            peak,
            remotePeak,
            remoteDropped,
          }
          if (remotePort) {
            silentReports = remotePeak < 0.0005 ? silentReports + 1 : 0
            // A quiet minute is worth a hint; a pause between sentences is not.
            const silent = silentReports >= 12
            if (Boolean(engineStore.remoteSilent) !== silent) {
              engineStore.remoteSilent = silent
              engineNotify()
            }
          }
          peak = 0
          remotePeak = 0
          try {
            socket.send(JSON.stringify(payload))
          } catch {}
        }
        const reportDrop = () => {
          const now = Date.now()
          if (now - lastDropStatsAt < 500) return
          lastDropStatsAt = now
          sendStats()
        }
        const enqueue = pcm => {
          queue.push(pcm)
          queued += pcm.length
          let lost = false
          while (queued > maxQueuedValues() && queue.length > 1) {
            const dropped = queue.shift()
            queued -= dropped.length
            droppedSamples += dropped.length / channels
            lost = true
          }
          flush()
          if (lost) reportDrop()
        }
        const connect = async () => {
          if (disposed) return
          const token = await getEngineToken()
          if (disposed) return
          const trackQuery = tracked ? plan.trackQuery : ''
          const separator = trackQuery ? '&' : '?'
          const ws = new WebSocket(`${WS_ORIGIN}/ingest${trackQuery}${separator}token=${encodeURIComponent(token)}`)
          socket = ws
          ws.onopen = () => flush()
          ws.onerror = () => {
            try {
              ws.close()
            } catch {}
          }
          ws.onclose = () => {
            if (socket === ws) socket = null
            if (disposed) return
            reconnects += 1
            reconnectTimer = setTimeout(() => void connect(), 1500)
          }
        }
        const startFallback = async () => {
          audio = new AudioContext({ sampleRate: 16000 })
          const resumeAudio = () => {
            if (audio && audio.state === 'suspended') void audio.resume()
          }
          document.addEventListener('visibilitychange', resumeAudio)
          audio.addEventListener('statechange', resumeAudio)
          detachAudio = () => {
            document.removeEventListener('visibilitychange', resumeAudio)
            audio.removeEventListener('statechange', resumeAudio)
          }
          resumeAudio()
          tracked = Boolean(audio.audioWorklet)
          if (!tracked && !micEnabled) {
            console.error('[dsh-meeting] system-audio-only recording needs AudioWorklet')
            return
          }
          channels = tracked ? Math.max(1, plan.channels) : 1
          const source = stream ? audio.createMediaStreamSource(stream) : null
          void connect()
          const micResampler = audio.sampleRate === 16000 ? null : createResampler(audio.sampleRate)
          const remoteResampler = audio.sampleRate === 16000 ? null : createResampler(audio.sampleRate)
          const remoteUpsampler = audio.sampleRate === 16000 ? null : createResampler(16000, audio.sampleRate)
          const toPcm = (float32, resampler, which) => {
            const float = resampler ? resampler.push(float32) : float32
            if (!float || float.length === 0) return new Int16Array(0)
            const pcm = new Int16Array(float.length)
            let loudest = 0
            for (let i = 0; i < float.length; i++) {
              const value = Math.max(-1, Math.min(1, float[i] || 0))
              pcm[i] = Math.round(value * 32767)
              const level = value < 0 ? -value : value
              if (level > loudest) loudest = level
            }
            if (which === 'remote') {
              if (loudest > remotePeak) remotePeak = loudest
            } else if (loudest > peak) {
              peak = loudest
            }
            return pcm
          }
          const pushFrame = (micPcm, remotePcm) => {
            const frames = Math.max(micPcm ? micPcm.length : 0, remotePcm ? remotePcm.length : 0)
            if (frames === 0) return
            let pcm
            if (channels === 1) {
              pcm = micPcm && micPcm.length === frames ? micPcm : new Int16Array(frames)
            } else {
              pcm = new Int16Array(frames * channels)
              for (let i = 0; i < frames; i++) {
                pcm[i * channels] = micPcm && i < micPcm.length ? micPcm[i] : 0
                pcm[i * channels + 1] = remotePcm && i < remotePcm.length ? remotePcm[i] : 0
              }
            }
            const merged = new Int16Array(carry.length + pcm.length)
            merged.set(carry)
            merged.set(pcm, carry.length)
            let offset = 0
            while (merged.length - offset >= flushValues()) {
              enqueue(merged.slice(offset, offset + flushValues()))
              offset += flushValues()
            }
            carry = merged.slice(offset)
          }
          if (audio.audioWorklet) {
            const code = CAPTURE_WORKLET_SOURCE
            const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }))
            await audio.audioWorklet.addModule(url)
            URL.revokeObjectURL(url)
            node = new AudioWorkletNode(audio, 'dsh-meeting-capture', {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              outputChannelCount: [1],
              processorOptions: { sampleRate: audio.sampleRate },
            })
            node.port.onmessage = event => {
              const message = event.data
              if (!message) return
              if (message.type === 'dropped') {
                remoteDropped += Math.round(((Number(message.samples) || 0) * 16000) / audio.sampleRate)
                reportDrop()
                return
              }
              if (!micEnabled) {
                if (message.remote) pushFrame(toPcm(message.remote, remoteResampler, 'remote'), null)
                return
              }
              if (!message.mic) return
              pushFrame(
                toPcm(message.mic, micResampler, 'mic'),
                channels === 2 && message.remote ? toPcm(message.remote, remoteResampler, 'remote') : null,
              )
            }
          } else {
            node = audio.createScriptProcessor(4096, 1, 1)
            node.onaudioprocess = event =>
              pushFrame(toPcm(event.inputBuffer.getChannelData(0), micResampler, 'mic'), null)
          }
          if (remotePort) {
            const remoteStillReady = () => {
              const current = engineStore.state
              if (current.remoteAudioPort !== remotePort) return false
              return !current.remoteAudio || current.remoteAudio.status === 'ready'
            }
            const connectRemote = () => {
              if (disposed) return
              if (!remoteStillReady()) {
                remoteTimer = setTimeout(connectRemote, 1500)
                return
              }
              let ws
              try {
                const token = engineStore.state.remoteAudioToken || ''
                ws = new WebSocket(
                  `ws://${ENGINE_HOST}:${remotePort}/audio${token ? `?token=${encodeURIComponent(token)}` : ''}`,
                )
              } catch {
                remoteTimer = setTimeout(connectRemote, 1500)
                return
              }
              remoteSocket = ws
              ws.binaryType = 'arraybuffer'
              ws.onmessage = event => {
                if (!node || !event.data || !event.data.byteLength) return
                try {
                  const pcm = new Int16Array(event.data)
                  let float = new Float32Array(pcm.length)
                  for (let i = 0; i < pcm.length; i++) float[i] = pcm[i] / 32768
                  if (remoteUpsampler) float = remoteUpsampler.push(float)
                  if (float.length > 0) node.port.postMessage({ pcmFloat: float }, [float.buffer])
                } catch {}
              }
              ws.onerror = () => {
                try {
                  ws.close()
                } catch {}
              }
              ws.onclose = () => {
                if (remoteSocket === ws) remoteSocket = null
                if (!disposed) remoteTimer = setTimeout(connectRemote, 1500)
              }
            }
            connectRemote()
          }
          statsTimer = setInterval(sendStats, 5000)
          gain = audio.createGain()
          gain.gain.value = 0
          let driver = source
          if (!driver) {
            silentSource = audio.createConstantSource()
            silentSource.offset.value = 0
            silentSource.start()
            driver = silentSource
          }
          driver.connect(node)
          node.connect(gain)
          gain.connect(audio.destination)
          keepAlive = audio.createOscillator()
          keepAlive.frequency.value = 20
          keepAliveGain = audio.createGain()
          keepAliveGain.gain.value = 1e-4
          keepAlive.connect(keepAliveGain)
          keepAliveGain.connect(audio.destination)
          keepAlive.start()
        }
        const start = async () => {
          const { micProcessing, micDeviceId } = engineStore.state
          if (micEnabled) {
            stream = await openMicrophone(micProcessing, micDeviceId)
            if (disposed) return
            const track = stream.getAudioTracks()[0]
            micLabel = track ? track.label : ''
          }
          await startFallback()
        }
        start().catch(error => {
          if (disposed) return
          engineStore.captureError = error && typeof error.name === 'string' && error.name ? error.name : 'CaptureError'
          engineNotify()
          console.error('[dsh-meeting] microphone unavailable:', error)
        })
        return () => {
          disposed = true
          if (detachAudio) detachAudio()
          if (reconnectTimer) clearTimeout(reconnectTimer)
          if (statsTimer) clearInterval(statsTimer)
          try {
            remoteSocket && remoteSocket.close()
          } catch {}
          if (remoteTimer) clearTimeout(remoteTimer)
          try {
            silentSource && silentSource.stop()
          } catch {}
          try {
            silentSource && silentSource.disconnect()
          } catch {}
          try {
            keepAlive && keepAlive.stop()
          } catch {}
          try {
            keepAlive && keepAlive.disconnect()
          } catch {}
          try {
            keepAliveGain && keepAliveGain.disconnect()
          } catch {}
          try {
            node && node.disconnect()
          } catch {}
          try {
            gain && gain.disconnect()
          } catch {}
          try {
            stream && stream.getTracks().forEach(track => track.stop())
          } catch {}
          try {
            socket && socket.close()
          } catch {}
          try {
            audio && audio.close()
          } catch {}
        }
      }, [recording])
    }
    function MicrophoneKeeper() {
      const state = useEngineState()
      useMicrophone(state.status === 'recording')
      return null
    }
    function MeetingIcon() {
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: 18,
          height: 18,
          'aria-hidden': true,
          focusable: 'false',
          style: { display: 'block', pointerEvents: 'none' },
        },
        h('rect', { x: 9, y: 3, width: 6, height: 11, rx: 3, fill: 'currentColor' }),
        h('path', {
          d: 'M5.5 11.5a6.5 6.5 0 0 0 13 0',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
        }),
        h('path', { d: 'M12 18v3', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
        h('rect', { x: 6, y: 21, width: 12, height: 1.6, rx: 0.8, fill: 'currentColor' }),
      )
    }
    const {
      btnPrimary: btnPrimary,
      btnSecondary: btnSecondary,
      btnGhost: btnGhost,
      textButton: textButton,
      tabActive: tabActive,
      tabIdle: tabIdle,
      chip: chip,
      chipRemovable: chipRemovable,
      chipName: chipName,
      card: card,
      label2: label2,
      hint: hint,
      sectionTitle: sectionTitle,
    } = design
    const serifTitle = (size, extra = {}) => ({
      fontFamily: SERIF,
      fontSize: size,
      fontWeight: 600,
      lineHeight: 1.3,
      color: T.label,
      ...extra,
    })
    const section = label => h('div', { style: sectionTitle() }, label)
    const settingRow = (label, control2, options = {}) => {
      const named =
        control2 &&
        control2.type === 'input' &&
        control2.props &&
        control2.props.type === 'number' &&
        !control2.props['aria-label'] &&
        typeof label === 'string'
          ? { ...control2, props: { ...control2.props, 'aria-label': label } }
          : control2
      return h(
        'div',
        { key: options.key, style: fieldRow() },
        h('span', { style: label2() }, label),
        h('div', { style: { minWidth: 0 } }, named, options.hint ? h('div', { style: hint() }, options.hint) : null),
      )
    }
    const toggleRow = (label, checked, onchange, options = {}) =>
      h(
        'label',
        {
          key: options.key,
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            gap: space.sm,
            fontSize: type.sm,
            lineHeight: 1.55,
            cursor: 'pointer',
            margin: options.margin ?? '0 0 4px',
          },
        },
        h('input', {
          type: 'checkbox',
          checked,
          onChange: event => onchange(event.target.checked),
          style: { marginTop: 3, accentColor: T.brand },
        }),
        h('span', null, label),
      )
    const divider = () => h('span', { style: { width: 1, height: 18, background: T.border1, flex: '0 0 auto' } })
    const visuallyHidden = Object.freeze({
      position: 'absolute',
      width: 1,
      height: 1,
      overflow: 'hidden',
      clipPath: 'inset(50%)',
      whiteSpace: 'nowrap',
    })
    const actionButton = (label, onClick, options = {}) => {
      const blocked = options.disabled === true
      const reason = blocked ? (options.reason ?? options.title ?? null) : null
      const reasonId = reason ? domKey('reason', options.key ?? label) : undefined
      const rest =
        options.size === 'small' ? { ...btnGhost(), height: 24, fontSize: type.xs, padding: '0 7px' } : btnGhost()
      return h(
        'button',
        {
          key: options.key,
          type: 'button',
          onClick: blocked ? (reason && options.onBlocked ? () => options.onBlocked(reason) : undefined) : onClick,
          'aria-disabled': blocked ? 'true' : undefined,
          'aria-describedby': reasonId,
          'aria-expanded': options.expanded,
          'aria-controls': options.controls,
          title: reason ?? options.title ?? options.ariaLabel,
          'aria-label': options.ariaLabel,
          className: 'dshm-btn',
          style: { ...rest, ...(blocked ? disabledStyle : {}) },
        },
        label,
        reasonId ? h('span', { id: reasonId, style: visuallyHidden }, reason) : null,
      )
    }
    const smallButton = (label, onClick, key) => actionButton(label, onClick, { key, size: 'small' })
    const trapTabKey = event => {
      if (event.key !== 'Tab' || typeof event.currentTarget?.querySelectorAll !== 'function') return
      const focusable = [
        ...event.currentTarget.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter(node => !node.hasAttribute('aria-hidden'))
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = typeof document !== 'undefined' ? document.activeElement : null
      if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    const tablistKeys = (values, onSelect) => event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      const current = event.target
      const tabs =
        typeof event.currentTarget?.querySelectorAll === 'function'
          ? [...event.currentTarget.querySelectorAll('[role="tab"]')]
          : []
      const at = tabs.indexOf(current)
      if (at < 0 || tabs.length === 0) return
      event.preventDefault()
      const step = event.key === 'ArrowRight' ? 1 : tabs.length - 1
      const next = (at + step) % tabs.length
      if (tabs[next] && typeof tabs[next].focus === 'function') tabs[next].focus()
      onSelect(values[next])
    }
    const pageTabButton = ({ label, value, active, onSelect }) =>
      h(
        'button',
        {
          key: value,
          type: 'button',
          role: 'tab',
          'aria-selected': active ? 'true' : 'false',
          'aria-current': active ? 'page' : undefined,
          onClick: () => onSelect(value),
          style: active ? tabActive() : tabIdle(),
        },
        label,
      )
    const settingsTabButton = ({ id, label, active, onSelect }) =>
      h(
        'button',
        {
          key: id,
          type: 'button',
          role: 'tab',
          'aria-selected': active ? 'true' : 'false',
          'aria-current': active ? 'page' : undefined,
          onClick: () => onSelect(id),
          style: active ? { ...tabActive(), marginRight: space.md } : { ...tabIdle(), marginRight: space.md },
        },
        label,
      )
    const languageOptions = autoLabel => [
      h('option', { key: 'auto', value: 'auto', style: optionStyle }, autoLabel),
      ...LANGS.map(lang => h('option', { key: lang.code, value: lang.code, style: optionStyle }, lang.name)),
    ]
    const numberInput = (value, step, min, max, onchange, label = '') =>
      h('input', {
        type: 'number',
        step,
        min,
        max,
        defaultValue: value,
        'aria-label': label || undefined,
        onBlur: event => onchange(Number(event.target.value)),
        style: { ...field(), width: 84 },
      })
    const modelRow = ({ t, modelKey, label, note, size, installed, offline, onDownload }) =>
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: space.sm + 2,
            padding: '8px 0',
            borderBottom: `1px solid ${T.border1}`,
          },
        },
        h(
          'div',
          { style: { flex: 1, minWidth: 0 } },
          h('div', { style: { fontSize: type.sm, lineHeight: 1.5 } }, label),
          note ? h('div', { style: hint() }, note) : null,
        ),
        h(
          'span',
          { style: { ...label2(), color: installed ? T.success : T.warn, whiteSpace: 'nowrap' } },
          installed ? t('installed') : t('missing'),
        ),
        installed
          ? null
          : h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                style: { ...btnSecondary(), ...(offline ? disabledStyle : {}) },
                disabled: offline,
                title: offline ? t('engineOfflineHint') : undefined,
                onClick: () => onDownload(modelKey),
              },
              `${t('download')} ${size}`,
            ),
      )
    const EFFORT_LEVELS = [
      ['auto', 'effortAuto'],
      ['off', 'effortOff'],
      ['low', 'effortLow'],
      ['high', 'effortHigh'],
      ['max', 'effortMax'],
    ]
    const CONTEXT_LEVELS = [0, 1, 2, 3, 4, 5]
    const modelSelect = ({ t, value, settingKey, routes, onPatch, compact = false, label = null, hint = null }) =>
      h(
        'select',
        {
          value,
          onChange: event => void onPatch({ [settingKey]: event.target.value }),
          title: hint || t(settingKey),
          'aria-label': label || t(settingKey),
          style: {
            ...field(),
            maxWidth: 220,
            ...(compact ? { height: 26, fontSize: type.xs, padding: '0 6px' } : {}),
          },
        },
        h('option', { value: 'auto', style: optionStyle }, t('autoModel')),
        (routes || []).map(item =>
          h(
            'option',
            {
              key: `${item.provider}|${item.model}`,
              value: `${item.provider}|${item.model}`,
              style: optionStyle,
            },
            item.name || item.model,
          ),
        ),
      )
    const QuickControls = createQuickControls({ React, h, design: design, modelSelect })
    const effortSelect = ({ t, value, settingKey, onPatch }) =>
      h(
        'select',
        {
          value,
          onChange: event => void onPatch({ [settingKey]: event.target.value }),
          title: t(settingKey),
          'aria-label': t(settingKey),
          style: { ...field(), maxWidth: 220 },
        },
        EFFORT_LEVELS.map(([level, label]) => h('option', { key: level, value: level, style: optionStyle }, t(label))),
      )
    const contextSelect = ({ t, value, settingKey, onPatch }) =>
      h(
        'select',
        {
          value: String(value),
          onChange: event => void onPatch({ [settingKey]: Number(event.target.value) }),
          title: t(settingKey),
          'aria-label': t(settingKey),
          style: { ...field(), maxWidth: 220 },
        },
        CONTEXT_LEVELS.map(n =>
          h(
            'option',
            { key: n, value: String(n), style: optionStyle },
            n === 0 ? t('contextOff') : t('contextLines', { n }),
          ),
        ),
      )
    const effortRow = ({ t, label, hint: note, settingKey, value, onPatch }) =>
      settingRow(label, effortSelect({ t, value, settingKey, onPatch }), { key: settingKey, hint: note })
    const contextRow = ({ t, label, hint: note, settingKey, value, onPatch }) =>
      settingRow(label, contextSelect({ t, value, settingKey, onPatch }), { key: settingKey, hint: note })
    const promptField = (t, { label, note, placeholder, value, settingKey, onPatch, rows = 6 }) =>
      h(
        'div',
        { key: settingKey, style: { margin: `${space.sm}px 0` } },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'baseline',
              gap: space.sm,
              marginBottom: space.xs,
              flexWrap: 'wrap',
            },
          },
          h('span', { style: { fontSize: type.sm, color: T.label } }, label),
          h('span', { style: label2() }, note),
        ),
        h('textarea', {
          'aria-label': label,
          defaultValue: value ?? '',
          placeholder,
          rows,
          onBlur: event => void onPatch({ [settingKey]: event.target.value }),
          style: { ...textarea(), width: '100%', minHeight: 96 },
        }),
      )
    const statusDot = (color, recording) =>
      h('span', {
        'aria-hidden': true,
        className: recording ? 'dshm-dot-rec' : undefined,
        style: {
          width: 8,
          height: 8,
          borderRadius: 4,
          flex: '0 0 auto',
          background: color,
          boxSizing: 'border-box',
        },
      })
    function CaptionRow({
      t,
      caption,
      query,
      highlight,
      currentMatchId,
      playingId,
      speakerIds,
      speakerNumbers,
      isRenaming,
      renameValue,
      refinedOpen,
      onPlay,
      onPlayText,
      onRenameInput,
      onRenameCommit,
      onRenameCancel,
      onOpenSpeakerMenu,
      onToggleRefined,
    }) {
      const liveMatchName = caption.speaker == null ? (caption.voiceMatch?.name ?? null) : null
      const playText = onPlayText ?? onPlay
      const hasSpeakerControl =
        caption.speaker != null || caption.speakerConfidence === 0 || speakerIds.length > 0 || liveMatchName
      return h(
        'div',
        {
          key: caption.id,
          id: domKey('mtg', caption.id),
          className: 'dshm-hover-soft',
          style: {
            display: 'grid',
            gridTemplateColumns: 'auto auto minmax(0, 1fr)',
            columnGap: space.sm + 2,
            rowGap: 2,
            alignItems: 'baseline',
            padding: `${space.xs}px ${space.sm}px`,
            borderRadius: radius.sm,
            background:
              playingId === caption.id
                ? COLORS.accentTint
                : highlight === caption.id
                  ? COLORS.highlight
                  : currentMatchId === caption.id
                    ? COLORS.searchMatch
                    : 'transparent',
            boxShadow: playingId === caption.id ? `inset 2px 0 0 ${ACCENT}` : undefined,
            'data-playing': playingId === caption.id ? 'true' : undefined,
          },
        },
        h(
          'button',
          {
            type: 'button',
            title: `${playingId === caption.id ? t('stopClip') : t('playClip')} · ${caption.id}`,
            'aria-label': playingId === caption.id ? t('stopClip') : t('playClip'),
            onClick: () => onPlay(caption),
            className: 'dshm-btn',
            style: {
              justifySelf: 'start',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              border: 'none',
              background: 'transparent',
              color: T.label2,
              font: 'inherit',
              fontSize: type.xs,
              padding: 0,
              cursor: 'pointer',
              ...mono,
            },
          },
          h('span', { style: { fontSize: 9, opacity: 0.8 } }, playingId === caption.id ? '■' : '▶'),
          fmtTime(caption.t0),
        ),
        !hasSpeakerControl
          ? h('span')
          : liveMatchName
            ? h('span', { title: t('voiceprintLiveHint'), style: { ...chip(), justifySelf: 'start' } }, liveMatchName)
            : isRenaming
              ? h('input', {
                  autoFocus: true,
                  list: NAME_LIST_ID,
                  value: renameValue,
                  'aria-label': t('speakerPlaceholder'),
                  placeholder: t('speakerPlaceholder'),
                  onChange: event => onRenameInput(event.target.value),
                  onKeyDown: event => {
                    if (event.key === 'Enter') void onRenameCommit()
                    if (event.key === 'Escape') onRenameCancel()
                  },
                  onBlur: () => void onRenameCommit(),
                  style: { ...field(), height: 22, width: 96, fontSize: type.xs, padding: '0 6px' },
                })
              : h(
                  'button',
                  {
                    type: 'button',
                    title: t('speakerHint'),
                    onClick: event => onOpenSpeakerMenu(caption, event),
                    className: 'dshm-btn',
                    style: {
                      justifySelf: 'start',
                      display: 'inline-block',
                      fontSize: type.xs,
                      fontWeight: 600,
                      letterSpacing: '0.02em',
                      lineHeight: 1.5,
                      padding: 0,
                      borderRadius: 0,
                      border: 'none',
                      background: 'transparent',
                      color: T.label2,
                      font: 'inherit',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      opacity: caption.speaker == null ? 0.7 : 1,
                    },
                  },
                  caption.speaker == null ? t('speakerUnknown') : captionSpeakerLabel(t, caption, speakerNumbers),
                ),
        h(
          'div',
          {
            onClick: transcriptClick(() => playText(caption)),
            style: { minWidth: 0, fontSize: type.md, lineHeight: 1.6, color: T.label, cursor: 'pointer' },
          },
          h(
            'span',
            {
              role: 'button',
              tabIndex: 0,
              'data-transcript-play': caption.id,
              title: `${playingId === caption.id ? t('stopClip') : t('playClip')} · ${fmtTime(caption.t0)}`,
              onKeyDown: transcriptKeys(() => playText(caption)),
              className: 'dshm-hover-soft',
              style: { borderRadius: radius.sm, outlineOffset: 2 },
            },
            renderCaptionText(caption, query),
          ),
          ...translationLines(caption),
          caption.refined
            ? h(
                'div',
                {
                  style: {
                    display: 'flex',
                    gap: space.sm,
                    alignItems: 'flex-start',
                    marginTop: space.xs,
                  },
                },
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => onToggleRefined(caption.id),
                    title: t('showRefined'),
                    'aria-label': t('showRefined'),
                    'aria-expanded': refinedOpen,
                    className: 'dshm-btn',
                    style: {
                      ...btnGhost(),
                      height: 20,
                      minWidth: 22,
                      padding: '0 6px',
                      fontSize: 11,
                      borderColor: COLORS.accentLine,
                      color: COLORS.accentText,
                    },
                  },
                  t('refinedShort'),
                ),
                refinedOpen
                  ? // Refined text is marked by a thin accent rule, not by colour alone.
                    h(
                      'div',
                      {
                        style: {
                          fontSize: type.sm,
                          lineHeight: 1.6,
                          color: T.label,
                          opacity: 0.85,
                          paddingLeft: space.sm,
                          borderLeft: `2px solid ${ACCENT}`,
                        },
                      },
                      caption.refined,
                    )
                  : null,
              )
            : null,
        ),
      )
    }
    const MemoCaptionRow = memo(CaptionRow)
    function speakerLabelOf(t, turn, speakerNumbers) {
      if (turn && turn.name) return String(turn.name)
      const n = speakerNumber(turn, speakerNumbers)
      return n == null ? t('speakerLabel') : t('speakerNumbered', { n })
    }
    function markText(text, query) {
      const source = String(text ?? '')
      const needle = String(query ?? '').trim()
      if (!needle) return source
      const out = []
      const lower = source.toLowerCase()
      const target = needle.toLowerCase()
      let at = 0
      for (;;) {
        const found = lower.indexOf(target, at)
        if (found < 0) break
        if (found > at) out.push(source.slice(at, found))
        out.push(
          h(
            'mark',
            { key: `m${found}`, style: { background: COLORS.mark, color: 'inherit' } },
            source.slice(found, found + needle.length),
          ),
        )
        at = found + needle.length
      }
      if (at < source.length) out.push(source.slice(at))
      return out
    }
    const hasSelectedTranscript = () => {
      if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return false
      const selection = window.getSelection()
      return Boolean(selection && String(selection).trim())
    }
    /** Clicking transcript text plays its segment; selecting text to copy must never start audio. */
    const transcriptClick = play => event => {
      if (!play) return
      if (event) {
        if (
          event.defaultPrevented ||
          event.button === 1 ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.shiftKey
        )
          return
        const target = event.target
        if (target && typeof target.closest === 'function' && target.closest('button, a, input, textarea, select'))
          return
      }
      if (hasSelectedTranscript()) return
      play()
    }
    const transcriptKeys = play => event => {
      if (!event || (event.key !== 'Enter' && event.key !== ' ')) return
      if (typeof event.preventDefault === 'function') event.preventDefault()
      play()
    }
    function DialogueTurn({ t, turn, playingId, highlight, query, onPlay, onPlayText, speakerNumbers, captionsById }) {
      const paragraphs = turnParagraphs(turn, captionsById)
      const playText = onPlayText ?? onPlay
      const first = { id: turn.captionIds[0], t0: turn.t0, t1: turn.t1, source: turn.source }
      const playing = playingId === first.id
      const inTurn = Boolean(playingId) && turn.captionIds.includes(playingId)
      const marked = Boolean(highlight) && turn.captionIds.includes(highlight)
      const translations = Object.entries(turn.translations ?? {}).filter(
        ([, line]) => typeof line === 'string' && line.trim(),
      )
      return h(
        'div',
        {
          id: domKey('mtg', first.id),
          style: {
            padding: `${space.sm + 2}px ${space.md}px`,
            marginLeft: space.xs,
            borderLeft: `2px solid ${marked || inTurn ? COLORS.accent : T.border1}`,
            marginBottom: space.sm,
            ...(marked ? { background: COLORS.highlight } : {}),
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'baseline',
              flexWrap: 'wrap',
              gap: `${space.xs}px ${space.md}px`,
              marginBottom: space.xs,
            },
          },
          h(
            'span',
            { style: { fontWeight: 600, fontSize: type.sm, color: T.label } },
            speakerLabelOf(t, turn, speakerNumbers),
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: () => onPlay(first),
              title: `${playing ? t('stopClip') : t('playClip')} · ${first.id}`,
              'aria-label': `${playing ? t('stopClip') : t('playClip')} ${fmtTime(turn.t0)}`,
              style: { ...textButton(), ...mono, color: T.label2, padding: 0 },
            },
            `${playing ? '■ ' : ''}${fmtTime(turn.t0)}`,
          ),
          turn.count > 1
            ? h('span', { style: { fontSize: type.xs, color: T.label2 } }, t('turnCount', { n: turn.count }))
            : null,
        ),
        ...paragraphs.map((para, index) =>
          h(
            'p',
            {
              key: `${para.captionId ?? 'p'}${index}`,
              id: index > 0 && para.first && para.captionId ? domKey('mtg', para.captionId) : undefined,
              'data-playing': para.captionId === playingId ? 'true' : undefined,
              style: {
                margin: index === 0 ? 0 : `${space.xs}px 0 0`,
                fontSize: type.md,
                lineHeight: 1.65,
                color: T.label,
                background: para.captionId === playingId ? COLORS.accentTint : undefined,
                boxShadow: para.captionId === playingId ? `inset 2px 0 0 ${ACCENT}` : undefined,
                borderRadius: radius.sm,
                scrollMarginBlock: 48,
              },
            },
            index > 0 && para.first && para.captionId && para.t0 != null
              ? h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => onPlay({ id: para.captionId, t0: para.t0, t1: para.t1, source: para.source }),
                    title: `${playingId === para.captionId ? t('stopClip') : t('playClip')} · ${para.captionId}`,
                    'aria-label': `${t('playClip')} ${fmtTime(para.t0)}`,
                    style: {
                      ...textButton(),
                      ...mono,
                      color: playingId === para.captionId ? ACCENT : T.label2,
                      padding: 0,
                      marginRight: space.xs,
                      fontSize: type.xs,
                    },
                  },
                  fmtTime(para.t0),
                )
              : null,
            h(
              'span',
              {
                role: 'button',
                tabIndex: 0,
                'data-transcript-play': para.captionId ?? first.id,
                title: `${playingId === para.captionId ? t('stopClip') : t('playClip')} · ${fmtTime(para.t0 ?? first.t0)}`,
                onClick: transcriptClick(() =>
                  playText({
                    id: para.captionId ?? first.id,
                    t0: para.t0 ?? first.t0,
                    t1: para.t1 ?? first.t1,
                    source: para.source ?? first.source,
                  }),
                ),
                onKeyDown: transcriptKeys(() =>
                  playText({
                    id: para.captionId ?? first.id,
                    t0: para.t0 ?? first.t0,
                    t1: para.t1 ?? first.t1,
                    source: para.source ?? first.source,
                  }),
                ),
                className: 'dshm-hover-soft',
                style: { cursor: 'pointer', borderRadius: radius.sm, outlineOffset: 2 },
              },
              markText(para.text, query),
            ),
          ),
        ),
        translations.length > 0
          ? h(
              'div',
              {
                role: 'button',
                tabIndex: 0,
                title: `${playing ? t('stopClip') : t('playClip')} · ${fmtTime(turn.t0)}`,
                onClick: transcriptClick(() => playText(first)),
                onKeyDown: transcriptKeys(() => playText(first)),
                className: 'dshm-hover-soft',
                style: {
                  marginTop: space.xs,
                  fontSize: type.sm,
                  lineHeight: 1.6,
                  color: T.label2,
                  cursor: 'pointer',
                  borderRadius: radius.sm,
                },
              },
              translations.map(([lang, line]) =>
                h(
                  'div',
                  { key: lang },
                  h('span', { style: mono }, LANG_TAGS[lang] ?? lang),
                  ' ',
                  markText(line, query),
                ),
              ),
            )
          : null,
      )
    }
    function DialogueView({ t, turns, status, query, highlight, playingId, onPlay, onPlayText, captions }) {
      const captionsById = React.useMemo(
        () => new Map((Array.isArray(captions) ? captions : []).map(caption => [String(caption.id), caption])),
        [captions],
      )
      if (!Array.isArray(turns) || turns.length === 0) {
        return h(
          'div',
          { style: { padding: `${space.xl * 2}px ${space.lg}px`, textAlign: 'center', color: T.label2 } },
          h('div', { style: serifTitle(type.lg, { color: T.label, marginBottom: space.sm }) }, t('emptyTitle')),
          h(
            'div',
            { style: { fontSize: type.sm, lineHeight: 1.7 } },
            status === 'offline' ? t('engineDown') : t('emptyTranscript'),
          ),
        )
      }
      const speakerNumbers = React.useMemo(() => speakerOrdinals(captions), [captions])
      return turns.map(turn =>
        h(DialogueTurn, {
          key: turn.id,
          t,
          turn,
          playingId,
          highlight,
          query,
          onPlay,
          onPlayText,
          speakerNumbers,
          captionsById,
        }),
      )
    }
    function TranscriptView({ t, captions, status, renaming, showRefined, openRefined, ...row }) {
      const speakerNumbers = React.useMemo(() => speakerOrdinals(captions), [captions])
      if (captions.length === 0) {
        return h(
          'div',
          {
            style: {
              padding: `${space.xl * 2}px ${space.lg}px`,
              textAlign: 'center',
              color: T.label2,
            },
          },
          h('div', { style: serifTitle(type.lg, { color: T.label, marginBottom: space.sm }) }, t('emptyTitle')),
          h(
            'div',
            { style: { fontSize: type.sm, lineHeight: 1.7 } },
            status === 'offline' ? t('engineDown') : t('emptyTranscript'),
          ),
        )
      }
      return captions.map(caption => {
        const isRenaming = Boolean(renaming && renaming.id === caption.id)
        return h(MemoCaptionRow, {
          key: caption.id,
          t,
          caption,
          ...row,
          speakerNumbers,
          isRenaming,
          renameValue: isRenaming ? renaming.value : '',
          refinedOpen: Boolean(showRefined || openRefined[caption.id]),
        })
      })
    }
    function MinutesAuditNotice({ t, audit }) {
      const counts = (audit && audit.counts) || {}
      const stale = Boolean(audit && audit.stale)
      const status = audit && !stale ? audit.status : 'unverified'
      const text =
        status === 'verified'
          ? t('minutesVerified', { n: counts.verified ?? 0 })
          : status === 'partial'
            ? t('minutesPartial', { n: counts.verified ?? 0, pending: counts.pending ?? 0 })
            : status === 'review'
              ? t('minutesReview', { n: counts.pending ?? 0 })
              : stale
                ? t('minutesStale')
                : t('minutesUnverified')
      const verified = status === 'verified'
      return h(
        'div',
        {
          role: 'status',
          style: {
            margin: `0 0 ${space.md}px`,
            padding: `${space.sm}px ${space.md}px`,
            borderRadius: radius.sm,
            background: verified ? COLORS.verifiedBg : COLORS.warnBg,
            border: `1px solid ${verified ? COLORS.verifiedBorder : COLORS.annotationBorder}`,
            fontSize: type.xs,
            lineHeight: 1.6,
          },
        },
        h('div', { style: { fontWeight: 600, color: verified ? T.success : T.warn } }, verified ? `✓ ${text}` : text),
        (counts.repaired ?? 0) > 0 && !stale
          ? h('div', { style: { ...label2(), marginTop: 2 } }, t('minutesRepaired', { n: counts.repaired }))
          : null,
      )
    }
    const MINUTES_SECTION_KEYS = [
      ['overview', /^(速览|Overview|概要)$/],
      ['chapters', /^(会议要点|章节|Meeting highlights|Chapters|会議の要点|章立て)$/],
      ['qa', /^(问答|Q&A|質疑応答)$/],
      ['metrics', /^(关键指标|Key figures|主要指標)$/],
    ]
    // A section heading may itself be a jump link: `## [速览](#s0009)`.
    const plainMinutesHeading = heading => heading.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim()
    function splitMinutesSections(markdown) {
      const parts = { overview: [], chapters: [], qa: [], metrics: [], rest: [] }
      let current = 'rest'
      for (const line of String(markdown ?? '').split('\n')) {
        if (line.startsWith('## ')) {
          const heading = plainMinutesHeading(line.slice(3))
          const hit = MINUTES_SECTION_KEYS.find(([, pattern]) => pattern.test(heading))
          current = hit ? hit[0] : 'rest'
        }
        parts[current].push(line)
      }
      return Object.fromEntries(Object.entries(parts).map(([key, lines]) => [key, lines.join('\n').trim()]))
    }
    function nextPendingAnnotation(current, total, delta) {
      if (total <= 0) return null
      if (current === null || current < 0 || current >= total) return delta < 0 ? total - 1 : 0
      return (current + delta + total) % total
    }
    function usePendingAnnotations(source, meetingKey, viewKey = 'all') {
      const annotations = React.useMemo(() => pendingAnnotations(source), [source])
      const scope = meetingKey ?? ''
      const [picked, setPicked] = React.useState(null)
      const total = annotations.length
      const current =
        picked && picked.scope === scope && picked.source === source && picked.index >= 0 && picked.index < total
          ? picked.index
          : null
      const step = delta => {
        const next = nextPendingAnnotation(current, total, delta)
        if (next === null) return null
        setPicked({ scope, source, index: next })
        return next
      }
      React.useEffect(() => {
        if (current === null) return
        const node = document.getElementById(domKey('mtn', current))
        if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView(scrollOptions('center'))
      }, [picked, current, viewKey])
      return { annotations, total, current, step, reset: () => setPicked(null) }
    }
    function MinutesPendingNav({ t, total, current, onStep, sticky = false }) {
      if (total <= 0) return null
      const navButton = (key, label, delta, text) =>
        h(
          'button',
          {
            key,
            type: 'button',
            className: 'dshm-btn',
            'aria-label': label,
            'aria-describedby': current === null ? undefined : domKey('mtn', current),
            title: label,
            onClick: () => onStep(delta),
            style: { ...btnSecondary(), height: 26, padding: '0 8px', gap: 4, fontSize: type.xs },
          },
          text,
        )
      return h(
        'div',
        {
          role: 'group',
          'aria-label': t('minutesPendingNav'),
          style: {
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: space.xs,
            margin: `0 0 ${space.sm}px`,
            padding: `${space.xs}px ${space.sm}px`,
            borderRadius: radius.sm,
            borderBottom: `1px solid ${T.border1}`,
            background: sticky ? T.bgBase : 'transparent',
            fontSize: type.xs,
            lineHeight: 1.6,
            ...(sticky ? { position: 'sticky', top: 0, zIndex: 2 } : {}),
          },
        },
        h('span', { style: { fontWeight: 600, color: T.warn } }, t('minutesPendingLabel')),
        h(
          'span',
          { role: 'status', 'aria-live': 'polite', style: { ...mono, color: T.label2 } },
          current === null
            ? t('minutesPendingTotal', { n: total })
            : t('minutesPendingPosition', { current: current + 1, total }),
        ),
        h('span', { style: { flex: 1 } }),
        navButton('prev', t('minutesPendingPrev'), -1, `‹ ${t('minutesPendingPrevShort')}`),
        navButton('next', t('minutesPendingNext'), 1, `${t('minutesPendingNextShort')} ›`),
      )
    }
    const readImageFile = file =>
      new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(reader.error ?? new Error('cannot read image'))
        reader.readAsDataURL(file)
      })
    function NotesQaPane({ t, notes, qa, meetingId = null, onSaveNotes, onAsk, getTime = () => 0 }) {
      const [saveState, setSaveState] = React.useState('')
      const [draft, setDraft] = React.useState(null)
      const value = typeof draft === 'string' ? draft : (notes ?? '')
      const areaRef = React.useRef(null)
      const [token, setToken] = React.useState('')
      const [question, setQuestion] = React.useState(null)
      const questionText = typeof question === 'string' ? question : ''
      const timer = React.useRef(null)
      const latest = React.useRef(notes ?? '')
      const saveRef = React.useRef(onSaveNotes)
      saveRef.current = onSaveNotes
      React.useEffect(() => {
        latest.current = notes ?? ''
      }, [notes])
      React.useEffect(
        () => () => {
          if (timer.current) {
            clearTimeout(timer.current)
            timer.current = null
            void saveRef.current(latest.current)
          }
        },
        [],
      )
      const commit = value2 => {
        timer.current = null
        setSaveState('saving')
        void Promise.resolve(onSaveNotes(value2)).then(ok => setSaveState(ok ? 'saved' : 'failed'))
      }
      React.useEffect(() => {
        let live = true
        void getEngineToken()
          .then(next => {
            if (live) setToken(next || '')
          })
          .catch(() => {})
        return () => {
          live = false
        }
      }, [])
      const change = event => {
        latest.current = event.target.value
        setDraft(event.target.value)
        setSaveState('')
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => commit(latest.current), 900)
      }
      const blur = () => {
        if (!timer.current) return
        clearTimeout(timer.current)
        commit(latest.current)
      }
      const insertText = snippet => {
        const area = areaRef.current
        const current = latest.current ?? ''
        const start = area && typeof area.selectionStart === 'number' ? area.selectionStart : current.length
        const end = area && typeof area.selectionEnd === 'number' ? area.selectionEnd : current.length
        const next = insertAtSelection(current, snippet, start, end)
        latest.current = next
        setDraft(next)
        setSaveState('')
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => commit(latest.current), 900)
      }
      const addNote = () => {
        const pending = String(areaRef.noteDraft ?? '').trim()
        const entry = timestampedNote(pending, getTime())
        if (!entry) return
        insertText(entry)
        areaRef.noteDraft = ''
        const composer = typeof document !== 'undefined' ? document.getElementById('dshm-note-composer') : null
        if (composer) composer.value = ''
      }
      const pasteImages = async (files, seconds = getTime()) => {
        for (const file of files) {
          try {
            const data = await readImageFile(file)
            const result = await postJson('/notes/image', {
              ...(meetingId ? { id: meetingId } : {}),
              mime: file.type,
              data,
            })
            const name = result.ok ? result.data?.name : null
            if (typeof name !== 'string' || !name) {
              setSaveState('failed')
              continue
            }
            insertText(timestampedImageMarkdown(name, seconds))
          } catch {
            setSaveState('failed')
          }
        }
      }
      const paste = event => {
        const clipboard = event.clipboardData
        if (!clipboard) return
        const files = []
        for (const item of Array.from(clipboard.items || [])) {
          if (typeof item.type === 'string' && PASTE_IMAGE_TYPES.includes(item.type)) {
            const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null
            if (file) files.push(file)
          }
        }
        if (files.length === 0 && clipboard.files) {
          for (const file of Array.from(clipboard.files)) {
            if (file && PASTE_IMAGE_TYPES.includes(file.type)) files.push(file)
          }
        }
        if (files.length === 0) return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        if (event.currentTarget?.id === 'dshm-note-composer' && areaRef.current) {
          const end = String(latest.current ?? '').length
          areaRef.current.selectionStart = end
          areaRef.current.selectionEnd = end
        }
        void pasteImages(files, getTime())
      }
      const imageEntries = noteImageEntries(value)
      const imageUrl = name =>
        `${HTTP_ORIGIN}/notes/image?name=${encodeURIComponent(name)}` +
        (meetingId ? `&meeting=${encodeURIComponent(meetingId)}` : '') +
        `&token=${encodeURIComponent(token)}`
      const send = () => {
        const text = questionText.trim()
        if (!text) return
        setQuestion('')
        void onAsk(text)
      }
      const items = Array.isArray(qa) ? qa : []
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 } },
        h(
          'div',
          {
            style: { padding: `${space.sm}px ${space.lg}px`, fontSize: type.sm, fontWeight: 600, color: T.label },
          },
          t('myNotes'),
        ),
        h(
          'div',
          {
            role: 'group',
            'aria-label': t('noteComposerLabel'),
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: space.xs,
              margin: `0 ${space.lg}px ${space.sm}px`,
              minWidth: 0,
            },
          },
          h('input', {
            id: 'dshm-note-composer',
            type: 'text',
            placeholder: t('noteComposerPlaceholder'),
            'aria-label': t('noteComposerLabel'),
            onChange: event => {
              areaRef.noteDraft = event.target.value
            },
            onPaste: paste,
            onKeyDown: event => {
              if (event.nativeEvent && event.nativeEvent.isComposing) return
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                addNote()
              }
            },
            style: { ...field(), flex: 1, minWidth: 0 },
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              onClick: addNote,
              style: { ...btnSecondary(), flexShrink: 0 },
            },
            t('noteAdd'),
          ),
        ),
        h('textarea', {
          value,
          ref: areaRef,
          placeholder: t('notesPlaceholder'),
          'aria-label': t('myNotes'),
          onChange: change,
          onBlur: blur,
          onPaste: paste,
          style: {
            ...field(),
            margin: `0 ${space.lg}px`,
            minHeight: 90,
            flex: '0 0 auto',
            resize: 'vertical',
            fontFamily: 'inherit',
            lineHeight: 1.6,
          },
        }),
        h(
          'div',
          { style: { ...label2(), padding: `${space.xs}px ${space.lg}px`, minHeight: 18 } },
          saveState === 'saving'
            ? t('saving')
            : saveState === 'saved'
              ? t('notesSaved')
              : saveState === 'failed'
                ? t('notesSaveFailed')
                : t('notesHint'),
        ),
        imageEntries.length > 0
          ? h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'flex-start',
                  gap: space.sm,
                  padding: `0 ${space.lg}px ${space.sm}px`,
                },
              },
              ...imageEntries.map(entry =>
                token
                  ? h(
                      'figure',
                      {
                        key: entry.name,
                        style: { margin: 0, maxWidth: '100%', display: 'flex', flexDirection: 'column', gap: 3 },
                      },
                      h(
                        'a',
                        {
                          href: imageUrl(entry.name),
                          target: '_blank',
                          rel: 'noopener noreferrer',
                          style: { display: 'block', maxWidth: '100%' },
                        },
                        h('img', {
                          src: imageUrl(entry.name),
                          alt: t('noteImage'),
                          style: {
                            maxWidth: '100%',
                            maxHeight: 180,
                            borderRadius: radius.sm,
                            border: `1px solid ${T.border1}`,
                            display: 'block',
                          },
                        }),
                      ),
                      entry.time
                        ? h(
                            'figcaption',
                            { style: { ...label2(), ...mono, color: T.label2 } },
                            t('noteImageAt', { time: entry.time }),
                          )
                        : null,
                    )
                  : null,
              ),
            )
          : null,
        h(
          'div',
          {
            style: {
              borderTop: `1px solid ${T.border1}`,
              margin: `${space.xs}px 0 0`,
              padding: `${space.sm}px ${space.lg}px 0`,
              fontSize: type.sm,
              fontWeight: 600,
              color: T.label,
            },
          },
          t('askAi'),
        ),
        h(
          'div',
          { style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: `${space.xs}px ${space.lg}px` } },
          items.length === 0
            ? h('div', { style: hint() }, t('askHint'))
            : items.map(item =>
                h(
                  'div',
                  { key: item.qid, style: { marginBottom: space.sm, fontSize: type.sm, lineHeight: 1.6 } },
                  h('div', { style: { fontWeight: 600, color: T.label } }, `Q  ${item.q}`),
                  item.pending
                    ? h('div', { style: { ...label2(), marginTop: 2 } }, t('askPending'))
                    : item.error
                      ? h('div', { style: { color: T.error, marginTop: 2 } }, t('askFailed', { reason: item.error }))
                      : h('div', { style: { color: T.label, marginTop: 2, whiteSpace: 'pre-wrap' } }, item.a),
                ),
              ),
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              gap: space.xs,
              padding: `${space.xs}px ${space.lg}px ${space.sm}px`,
              borderTop: `1px solid ${T.border1}`,
            },
          },
          h('input', {
            type: 'text',
            value: questionText,
            placeholder: t('askPlaceholder'),
            'aria-label': t('askAi'),
            onChange: event => setQuestion(event.target.value),
            onKeyDown: event => {
              if (event.nativeEvent && event.nativeEvent.isComposing) return
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                send()
              }
            },
            style: { ...field(), flex: 1, minWidth: 0 },
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              onClick: send,
              disabled: !questionText.trim(),
              style: { ...btnPrimary(), ...(questionText.trim() ? {} : disabledStyle) },
            },
            t('askSend'),
          ),
        ),
      )
    }
    function ReadingColumns({ t, width, preference, children }) {
      const [ratio, setRatio] = React.useState(() => preference.current)
      const available = width - 12
      const min = Math.max(30, Math.ceil((370 / available) * 100))
      const max = 100 - min
      const clamp = value => Math.min(max, Math.max(min, Math.round(value)))
      const left = clamp(Number.isFinite(ratio) ? ratio : 50)
      const resize = value => {
        preference.current = clamp(value)
        setRatio(preference.current)
      }
      const onKeyDown = event => {
        const targets = { ArrowLeft: left - 2, ArrowRight: left + 2, Home: min, End: max, Enter: 50 }
        if (!Object.hasOwn(targets, event.key)) return
        event.preventDefault()
        event.stopPropagation()
        resize(targets[event.key])
      }
      return h(
        'div',
        {
          style: {
            display: 'grid',
            flex: 1,
            minHeight: 0,
            minWidth: 0,
            gridTemplateRows: 'minmax(0, 1fr)',
            gridTemplateColumns: `minmax(0, ${left}fr) 12px minmax(0, ${100 - left}fr)`,
          },
        },
        children[0],
        h(
          'div',
          {
            role: 'separator',
            tabIndex: 0,
            className: 'dshm-resize',
            'aria-label': t('columnResize'),
            'aria-describedby': 'dshm-resize-help',
            'aria-orientation': 'vertical',
            'aria-valuemin': min,
            'aria-valuemax': max,
            'aria-valuenow': left,
            'aria-valuetext': `${left}%`,
            title: t('columnResizeHint'),
            onKeyDown,
            onDoubleClick: () => resize(50),
            onPointerDown: event => {
              if (event.button !== 0 || !event.isPrimary) return
              event.currentTarget.focus({ preventScroll: true })
              event.currentTarget.setPointerCapture(event.pointerId)
            },
            onPointerMove: event => {
              const handle = event.currentTarget
              if (!handle.hasPointerCapture(event.pointerId)) return
              const rect = handle.parentElement.getBoundingClientRect()
              if (rect.width > 12) resize(((event.clientX - rect.left - 6) / (rect.width - 12)) * 100)
            },
          },
          h('span', { id: 'dshm-resize-help', style: visuallyHidden }, t('columnResizeHint')),
        ),
        children[1],
      )
    }
    function MeetingRightPane({ t, minutesProps, notesProps, tab, onSelect }) {
      const tabs = [
        ['minutes', t('minutes')],
        ['notes', t('notes')],
      ]
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 } },
        h(
          'div',
          {
            role: 'tablist',
            'aria-label': tabs.map(([, label]) => label).join(' / '),
            onKeyDown: tablistKeys(
              tabs.map(([key]) => key),
              onSelect,
            ),
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: space.xs,
              padding: `${space.xs}px ${space.md}px`,
              borderBottom: `1px solid ${T.border1}`,
              flexShrink: 0,
              flexWrap: 'wrap',
              minWidth: 0,
            },
          },
          ...tabs.map(([key, label]) =>
            h(
              'button',
              {
                key,
                type: 'button',
                role: 'tab',
                id: `dshm-right-${key}`,
                'aria-controls': 'dshm-right-content',
                'aria-selected': tab === key ? 'true' : 'false',
                onClick: () => onSelect(key),
                className: 'dshm-btn',
                style: {
                  ...chip(tab === key ? 'solid' : 'idle'),
                  cursor: 'pointer',
                  font: 'inherit',
                  padding: '2px 10px',
                  fontWeight: 600,
                  flexShrink: 0,
                },
              },
              label,
            ),
          ),
        ),
        h(
          'div',
          {
            role: 'tabpanel',
            id: 'dshm-right-content',
            'aria-labelledby': `dshm-right-${tab}`,
            style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 },
          },
          tab === 'minutes'
            ? h(MinutesSplitPane, minutesProps)
            : h(NotesQaPane, { ...notesProps, key: notesProps.meetingKey }),
        ),
      )
    }
    function MinutesSplitPane({
      t,
      minutes,
      audit,
      viewing,
      onJump,
      onCopy,
      busy = false,
      onGenerate,
      onCancel,
      cancelling = false,
      progress = null,
      meetingKey = null,
    }) {
      const source = viewing ? viewing.minutes : minutes
      const loaded = source !== null
      const hasMinutes = loaded && source.trim().length > 0
      const [section2, setSection] = React.useState(null)
      const parts = hasMinutes ? splitMinutesSections(source) : {}
      const tabs = hasMinutes
        ? [
            ['overview', t('sectionOverview')],
            ['chapters', t('sectionChapters')],
            ['qa', t('sectionQa')],
            ['metrics', t('sectionMetrics')],
            ['all', t('sectionAll')],
          ].filter(([key]) => key === 'all' || parts[key])
        : []
      const active = tabs.some(([key]) => key === section2) ? section2 : tabs[0]?.[0]
      const shown = hasMinutes ? (active === 'all' ? source : parts[active]) : ''
      const pending = usePendingAnnotations(hasMinutes ? source : '', meetingKey, active)
      const shownStart = hasMinutes ? (active === 'all' ? 0 : source.indexOf(shown)) : -1
      const annotationOffset = pending.annotations.filter(at => at < shownStart).length
      const annotationMarks = pending.total > 0 ? { offset: annotationOffset, current: pending.current } : null
      const stepAnnotation = delta => {
        const next = pending.step(delta)
        if (next === null || !hasMinutes || active === 'all') return
        const at = pending.annotations[next]
        const start = source.indexOf(shown)
        if (start < 0 || at < start || at >= start + shown.length) setSection('all')
      }
      const selectSection = key => {
        if (active !== key) pending.reset()
        setSection(key)
      }
      const generateLabel = hasMinutes ? t('regenerateMinutes') : t('generateMinutes')
      const progressText =
        busy && progress && Number(progress.total) > 0
          ? progress.stage === 'verify'
            ? t('minutesVerifying', { done: progress.done ?? 0, total: progress.total })
            : t('minutesDrafting', { done: progress.done ?? 0, total: progress.total })
          : busy
            ? t('minutesGenerating')
            : ''
      const actionButtonStyle = {
        ...btnSecondary(),
        height: 28,
        padding: '0 10px',
        fontSize: type.sm,
        flexShrink: 0,
      }
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 } },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: `${space.xs}px ${space.sm}px`,
              padding: `${space.sm}px ${space.md}px ${space.xs}px`,
              borderBottom: `1px solid ${T.border1}`,
              flexWrap: 'wrap',
              flexShrink: 0,
              minWidth: 0,
            },
          },
          h(
            'div',
            {
              role: 'tablist',
              'aria-label': t('minutes'),
              onKeyDown: tablistKeys(
                tabs.map(([key]) => key),
                selectSection,
              ),
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 2,
                flexWrap: 'wrap',
                flex: '1 1 auto',
                minWidth: 0,
              },
            },
            ...tabs.map(([key, label]) =>
              h(
                'button',
                {
                  key,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': active === key ? 'true' : 'false',
                  'aria-current': active === key ? 'page' : undefined,
                  onClick: () => selectSection(key),
                  className: 'dshm-btn',
                  style: {
                    ...(active === key ? tabActive() : tabIdle()),
                    marginRight: 0,
                    padding: '4px 2px',
                    fontSize: type.sm,
                    flexShrink: 0,
                    whiteSpace: 'nowrap',
                  },
                },
                label,
              ),
            ),
          ),
          // The minutes actions live on the pane itself and stay together as
          // one right-aligned group, dropping to their own line when narrow.
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: space.xs,
                flexShrink: 0,
                marginLeft: 'auto',
                flexWrap: 'wrap',
                minWidth: 0,
              },
            },
            busy
              ? h(
                  'span',
                  {
                    role: 'status',
                    'aria-live': 'polite',
                    style: { ...label2(), color: T.label2, flexShrink: 0 },
                  },
                  progressText,
                )
              : null,
            busy
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshm-btn',
                    onClick: () => {
                      if (onCancel && !cancelling) onCancel()
                    },
                    disabled: cancelling,
                    'aria-label': cancelling ? t('minutesStopping') : t('stopMinutes'),
                    style: { ...actionButtonStyle, ...(cancelling ? disabledStyle : {}) },
                  },
                  cancelling ? t('minutesStopping') : t('stopMinutes'),
                )
              : h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshm-btn',
                    onClick: () => {
                      if (onGenerate) onGenerate()
                    },
                    'aria-label': generateLabel,
                    style: actionButtonStyle,
                  },
                  generateLabel,
                ),
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                style: { ...actionButtonStyle, ...(hasMinutes ? {} : disabledStyle) },
                onClick: () => void onCopy(source),
                disabled: !hasMinutes,
              },
              t('copyMinutes'),
            ),
          ),
        ),
        pending.total > 0
          ? h(
              'div',
              { style: { padding: `${space.xs}px ${space.md}px 0` } },
              h(MinutesPendingNav, {
                t,
                total: pending.total,
                current: pending.current,
                onStep: stepAnnotation,
              }),
            )
          : null,
        h(
          'div',
          {
            style: {
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              padding: `${space.sm}px ${space.md}px ${space.lg}px`,
              fontSize: type.md,
              lineHeight: 1.75,
            },
          },
          !loaded
            ? h('div', { style: { ...label2(), padding: space.xl, textAlign: 'center' } }, t('loading'))
            : !hasMinutes
              ? h(MinutesPane, { t, minutes, audit, viewing, onJump, meetingKey })
              : h(
                  React.Fragment,
                  null,
                  active === 'all' || active === 'overview' ? h(MinutesAuditNotice, { t, audit }) : null,
                  renderMarkdown(shown, onJump, annotationMarks),
                ),
        ),
      )
    }
    function PlayerBar({ t, player, total }) {
      useClock(player.active)
      const [scrub, setScrub] = React.useState(null)
      const scrubRef = React.useRef(null)
      const maxTime = total > 0 ? total : Math.max(player.position(), 1)
      const elapsed = Math.min(maxTime, Math.max(0, scrub == null ? player.position() : scrub))
      const preview = next => {
        const value = Math.min(maxTime, Math.max(0, next))
        scrubRef.current = value
        setScrub(value)
        if (player.preview) player.preview(value)
      }
      const cancelPreview = () => {
        scrubRef.current = null
        setScrub(null)
        if (player.preview) player.preview(null)
      }
      const commit = () => {
        const at = scrubRef.current
        if (at == null) return
        scrubRef.current = null
        setScrub(null)
        player.seek(at)
      }
      const percent = total > 0 ? Math.min(100, (elapsed / total) * 100) : 0
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: `${space.xs + 2}px ${space.md}px`,
            borderTop: `1px solid ${T.border1}`,
            background: T.bgBase,
            flexShrink: 0,
            minWidth: 0,
          },
        },
        h(
          'button',
          {
            type: 'button',
            className: 'dshm-btn',
            'aria-label': player.active ? t('pause') : t('play'),
            onClick: player.toggle,
            disabled: !player.available,
            style: {
              ...btnPrimary(),
              width: 30,
              height: 30,
              padding: 0,
              borderRadius: 15,
              fontSize: type.xs,
              flexShrink: 0,
              ...(!player.available ? disabledStyle : {}),
            },
          },
          player.active ? '❚❚' : '▶',
        ),
        h(
          'span',
          {
            style: {
              ...mono,
              fontSize: type.xs,
              color: T.label2,
              whiteSpace: 'nowrap',
              minWidth: 34,
              textAlign: 'right',
            },
          },
          fmtTime(elapsed),
        ),
        h('input', {
          type: 'range',
          className: 'dshm-scrub',
          min: 0,
          max: maxTime,
          step: 0.1,
          value: elapsed,
          disabled: !player.available || total <= 0,
          'aria-label': t('playbackPosition'),
          'aria-valuetext': `${fmtTime(elapsed)} / ${fmtTime(total)}`,
          title: t('playbackSeekHint'),
          onChange: event => preview(Number(event.target.value)),
          onPointerUp: commit,
          onPointerCancel: cancelPreview,
          onKeyUp: commit,
          onBlur: commit,
          style: { '--dshm-progress': `${percent}%` },
        }),
        h(
          'span',
          { style: { ...mono, fontSize: type.xs, color: T.label2, whiteSpace: 'nowrap', minWidth: 34 } },
          fmtTime(total),
        ),
        h(
          'select',
          {
            className: 'dshm-btn',
            'aria-label': t('playSpeed'),
            title: t('playSpeed'),
            value: player.rate,
            onChange: event => player.setRate(Number(event.target.value)),
            style: {
              ...design.field(),
              width: 'auto',
              height: 24,
              padding: '0 4px',
              fontSize: type.xs,
              ...mono,
              color: T.label2,
              cursor: 'pointer',
              flexShrink: 0,
            },
          },
          ...PLAYBACK_RATES.map(rate => h('option', { key: rate, value: rate, style: optionStyle }, `${rate}×`)),
        ),
      )
    }

    function dateLabelText(when) {
      if (!when || typeof when === 'string') return String(when ?? '')
      return when.fallback ? String(when.date ?? '') : [when.date, when.time].filter(Boolean).join(' ')
    }
    function BackToPlayback({ t, view }) {
      if (!view.playbackAway || !view.playingId) return null
      return h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'center',
            padding: `${space.xs}px ${space.md}px`,
            borderTop: `1px solid ${T.border1}`,
            background: T.bgBase,
            flexShrink: 0,
          },
        },
        h(
          'button',
          {
            type: 'button',
            className: 'dshm-btn',
            'data-back-to-playback': 'true',
            title: t('backToPlaybackHint'),
            onClick: view.returnToPlayback,
            style: {
              ...btnSecondary(),
              height: 26,
              padding: '0 12px',
              fontSize: type.xs,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              whiteSpace: 'nowrap',
            },
          },
          `↓ ${t('backToPlayback')}`,
        ),
      )
    }
    function TranscriptSplitPane({
      t,
      title,
      dateLabel,
      wordCount,
      tags,
      turns,
      captions,
      status,
      view,
      speakerIds,
      speakers,
      player,
      durationSeconds,
      onCopyTranscript,
      listRef,
      onListScroll,
    }) {
      const total = durationSeconds ?? (captions.length > 0 ? captions[captions.length - 1].t1 : 0)
      const transcriptTags = Array.isArray(tags)
        ? tags.filter(tag => tag !== null && tag !== undefined && tag !== '')
        : []
      const shownTags = transcriptTags.slice(0, 3)
      const hiddenTags = transcriptTags.slice(shownTags.length)
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 } },
        // The masthead already announces the meeting; the record column only
        // needs a quiet header: which pane, how much text, when, and copy.
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'flex-start',
              gap: space.sm,
              padding: `${space.xs}px ${space.md}px`,
              borderBottom: `1px solid ${T.border1}`,
              flexShrink: 0,
              minWidth: 0,
            },
          },
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 } },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  columnGap: space.sm,
                  rowGap: 2,
                  minWidth: 0,
                  fontSize: type.xs,
                  lineHeight: 1.6,
                  color: T.label2,
                },
              },
              h(
                'span',
                {
                  title: title || undefined,
                  style: {
                    fontFamily: SERIF,
                    fontSize: type.md,
                    fontWeight: 600,
                    color: T.label,
                    whiteSpace: 'nowrap',
                  },
                },
                t('transcript'),
              ),
              h(
                'span',
                { style: { ...mono, whiteSpace: 'nowrap' } },
                t('wordCount', { n: wordCount, m: Math.max(1, Math.round(wordCount / 500)) }),
              ),
              dateLabel
                ? h(
                    'span',
                    {
                      style: {
                        ...mono,
                        whiteSpace: 'nowrap',
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      },
                    },
                    dateLabel,
                  )
                : null,
            ),
            shownTags.length > 0
              ? h(
                  'div',
                  {
                    title: transcriptTags.join(' · '),
                    style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, minWidth: 0 },
                  },
                  ...shownTags.map(tag =>
                    h(
                      'span',
                      {
                        key: tag,
                        style: { ...chip(), padding: '0 6px', fontSize: type.xs, lineHeight: 1.7, flexShrink: 0 },
                      },
                      tag,
                    ),
                  ),
                  hiddenTags.length > 0
                    ? h(
                        'span',
                        {
                          style: { ...label2(), ...mono, whiteSpace: 'nowrap', flexShrink: 0 },
                          title: hiddenTags.join(' · '),
                        },
                        `+${hiddenTags.length}`,
                      )
                    : null,
                )
              : null,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              onClick: () => void onCopyTranscript(),
              style: {
                ...btnSecondary(),
                height: 28,
                padding: '0 10px',
                fontSize: type.sm,
                flexShrink: 0,
                whiteSpace: 'nowrap',
              },
            },
            t('copyTranscript'),
          ),
        ),
        h(
          'div',
          {
            style: {
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              padding: `${space.sm}px ${space.md}px ${space.lg}px`,
              fontSize: type.md,
              lineHeight: 1.6,
            },
            ref: listRef,
            onScroll: onListScroll,
          },
          turns.length > 0
            ? h(DialogueView, {
                t,
                turns,
                captions,
                status,
                query: view.query,
                highlight: view.highlight,
                playingId: view.playingId,
                onPlay: view.playCaption,
                onPlayText: view.playCaptionText,
              })
            : h(TranscriptView, {
                t,
                captions,
                status,
                query: view.query,
                highlight: view.highlight,
                currentMatchId: view.currentMatchId,
                playingId: view.playingId,
                speakerIds,
                renaming: speakers.renaming,
                showRefined: view.showRefined,
                openRefined: view.openRefined,
                onPlay: view.playCaption,
                onPlayText: view.playCaptionText,
                onRenameInput: speakers.renameInput,
                onRenameCommit: speakers.commitRename,
                onRenameCancel: speakers.cancelRename,
                onOpenSpeakerMenu: speakers.openSpeakerMenu,
                onToggleRefined: view.toggleRefined,
              }),
        ),
        h(BackToPlayback, { t, view }),
        h(PlayerBar, { t, player, total }),
      )
    }
    function MinutesPane({ t, minutes, audit, viewing, onJump, meetingKey = null }) {
      const source = viewing ? viewing.minutes : minutes
      const pending = usePendingAnnotations(typeof source === 'string' ? source : '', meetingKey)
      if (source === null)
        return h('div', { style: { ...label2(), padding: space.xl, textAlign: 'center' } }, t('loading'))
      if (!source.trim()) {
        return h(
          'div',
          { style: { padding: space.lg, fontSize: type.sm, lineHeight: 1.7, color: T.label2 } },
          h('div', { style: serifTitle(type.lg, { marginBottom: space.sm }) }, t('minutesEmptyTitle')),
          h('div', { style: { marginBottom: space.md } }, t('minutesEmpty')),
          h(
            'div',
            { style: { ...card(), fontFamily: SERIF, fontSize: type.sm, lineHeight: 1.7, color: T.label } },
            t('minutesHint'),
          ),
        )
      }
      return h(
        'div',
        { style: { padding: `${space.xs}px ${space.xs}px ${space.xl}px`, fontSize: type.md, lineHeight: 1.7 } },
        h(MinutesPendingNav, {
          t,
          total: pending.total,
          current: pending.current,
          onStep: pending.step,
          sticky: true,
        }),
        h(MinutesAuditNotice, { t, audit }),
        renderMarkdown(source, onJump, pending.total > 0 ? { offset: 0, current: pending.current } : null),
      )
    }
    const EXPORT_FORMATS = [
      ['md', 'exportMd'],
      ['json', 'exportJson'],
      ['srt', 'exportSrt'],
      ['txt', 'exportTxt'],
    ]
    function LibraryFilters({ t, filter, onFilter, facets, searching, count }) {
      const tags = facets?.tags ?? []
      const selectedTag = String(filter.tag ?? '')
      const allTags = selectedTag && !tags.includes(selectedTag) ? [selectedTag, ...tags] : tags
      const dayKey = date =>
        String(date.getFullYear()) +
        '-' +
        String(date.getMonth() + 1).padStart(2, '0') +
        '-' +
        String(date.getDate()).padStart(2, '0')
      const today = new Date()
      const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6)
      const todayKey = dayKey(today)
      const quickRanges = [
        { key: 'today', label: t('libraryToday'), from: todayKey, to: todayKey },
        {
          key: 'last7',
          label: t('libraryLast7'),
          from: dayKey(weekStart),
          to: todayKey,
          title: t('libraryLast7Hint'),
        },
      ]
      const from = String(filter.from ?? '').trim()
      const to = String(filter.to ?? '').trim()
      const setDates = (nextFrom, nextTo) => onFilter({ ...filter, from: nextFrom, to: nextTo })
      const quickDate = range => {
        const active = from === range.from && to === range.to
        return h(
          'button',
          {
            key: 'library-date-' + range.key,
            type: 'button',
            className: 'dshm-btn',
            'aria-pressed': active ? 'true' : 'false',
            title: range.title,
            onClick: () => setDates(active ? '' : range.from, active ? '' : range.to),
            style: {
              ...chip(active ? 'accent' : 'idle'),
              cursor: 'pointer',
              font: 'inherit',
              fontWeight: active ? 600 : 400,
            },
          },
          range.label,
        )
      }
      const dateField = (key, label) =>
        h(
          'label',
          {
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              minWidth: 0,
              maxWidth: '100%',
              fontSize: type.xs,
              color: T.label2,
            },
          },
          label,
          h('input', {
            type: 'date',
            min: key === 'to' && from ? from : undefined,
            max: key === 'from' && to ? to : undefined,
            'aria-invalid': Boolean(from && to && from > to),
            value: filter[key] ?? '',
            'aria-label': label,
            onChange: event => onFilter({ ...filter, [key]: event.target.value }),
            style: {
              ...field(),
              height: 26,
              fontSize: type.xs,
              padding: '0 6px',
              flex: '1 1 100px',
              minWidth: 0,
              maxWidth: '100%',
            },
          }),
        )
      const TAG_FOLD_LIMIT = 8
      const tagsExpanded = filter.tagsExpanded === true
      const folded = allTags.length > TAG_FOLD_LIMIT
      const firstTags = allTags.slice(
        0,
        selectedTag && !allTags.slice(0, TAG_FOLD_LIMIT).includes(selectedTag) ? TAG_FOLD_LIMIT - 1 : TAG_FOLD_LIMIT,
      )
      const collapsedTags = selectedTag && !firstTags.includes(selectedTag) ? [...firstTags, selectedTag] : firstTags
      const shownTags = tagsExpanded ? allTags : collapsedTags
      const hiddenTagCount = allTags.length - collapsedTags.length
      const tagsId = 'dshm-library-tags'
      const tagChip = tag => {
        const active = filter.tag === tag
        return h(
          'button',
          {
            key: tag,
            type: 'button',
            'aria-pressed': active ? 'true' : 'false',
            title: '#' + tag,
            onClick: () => onFilter(toggleTag(filter, tag)),
            className: 'dshm-btn',
            style: {
              ...chip(active ? 'accent' : 'idle'),
              cursor: 'pointer',
              font: 'inherit',
              fontWeight: active ? 600 : 400,
              minWidth: 0,
            },
          },
          '#' + tag,
        )
      }
      return h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: space.sm,
            marginBottom: space.md,
            minWidth: 0,
          },
        },
        h(
          'div',
          { style: { display: 'flex', gap: space.sm, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 } },
          h('input', {
            type: 'search',
            value: filter.q ?? '',
            placeholder: t('librarySearchPlaceholder'),
            'aria-label': t('librarySearchPlaceholder'),
            onChange: event => onFilter({ ...filter, q: event.target.value }),
            style: { ...field(), flex: '1 1 160px', minWidth: 0, height: 30 },
          }),
          h(
            'span',
            { style: { ...label2(), ...mono, whiteSpace: 'nowrap' } },
            searching ? t('loading') : t('libraryCount', { n: count }),
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: space.sm, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 } },
          h(
            'select',
            {
              value: filter.project ?? '',
              'aria-label': t('libraryProject'),
              title: t('libraryProject'),
              onChange: event => onFilter({ ...filter, project: event.target.value }),
              style: { ...field(), flex: '1 1 140px', minWidth: 0, maxWidth: 180 },
            },
            h('option', { value: '', style: optionStyle }, t('libraryProjectAll')),
            (facets?.projects ?? []).map(project =>
              h('option', { key: project, value: project, style: optionStyle }, project),
            ),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                gap: space.sm,
                alignItems: 'center',
                flexWrap: 'wrap',
                flex: '1 1 280px',
                minWidth: 0,
              },
            },
            h(
              'div',
              {
                role: 'group',
                'aria-label': t('libraryQuickDates'),
                style: { display: 'flex', gap: space.sm, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 },
              },
              ...quickRanges.map(quickDate),
            ),
            dateField('from', t('libraryFrom')),
            dateField('to', t('libraryTo')),
            from || to
              ? actionButton(t('libraryClearDates'), () => setDates('', ''), { key: 'libraryClearDates' })
              : null,
          ),
          hasLibraryFilter(filter)
            ? actionButton(t('libraryReset'), () => onFilter({ q: '', project: '', tag: '', from: '', to: '' }), {
                key: 'libraryReset',
              })
            : null,
        ),
        allTags.length > 0
          ? h(
              'div',
              {
                style: {
                  display: 'flex',
                  gap: 6,
                  flexWrap: 'wrap',
                  alignItems: 'flex-start',
                  minWidth: 0,
                  maxWidth: '100%',
                },
              },
              h('span', { style: { ...label2(), paddingTop: 2 } }, t('libraryTags')),
              h(
                'div',
                {
                  id: tagsId,
                  style: {
                    display: 'flex',
                    gap: 6,
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    flex: '1 1 160px',
                    minWidth: 0,
                    maxWidth: '100%',
                  },
                },
                ...shownTags.map(tagChip),
              ),
              folded
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dshm-btn',
                      'aria-expanded': tagsExpanded ? 'true' : 'false',
                      'aria-controls': tagsId,
                      onClick: () => onFilter({ ...filter, tagsExpanded: !tagsExpanded }),
                      style: { ...chip('idle'), cursor: 'pointer', font: 'inherit' },
                    },
                    tagsExpanded ? t('libraryTagsLess') : t('libraryTagsMore', { n: hiddenTagCount }),
                  )
                : null,
            )
          : null,
      )
    }
    function LibraryRow({
      t,
      item,
      snippet,
      query,
      selected,
      onToggleSelected,
      onOpen,
      onEdit,
      exportOpen,
      onToggleExport,
      onExport,
      locale,
    }) {
      const info = item.info ?? {}
      const title = meetingTitleOf(item, t('untitled'))
      const when = meetingDateLabel(item.id, item.startedAt, locale)
      const badges = []
      if (item.minutes || item.recutMinutes) {
        badges.push([t('badgeMinutes'), !item.minutes && item.recutMinutes ? t('badgeMinutesRecut') : undefined])
      }
      if (item.refined) badges.push([t('badgeRefined')])
      if (item.recutId || item.recutOf) badges.push([t('badgeRecut')])
      if (item.diarization) badges.push([t('badgeSpeaker')])
      if (item.importedFrom) badges.push([t('badgeImported'), item.importedFrom])
      if (item.translated === true) badges.push([t('badgeTranslated')])
      const tags = Array.isArray(info.tags) ? info.tags : []
      return h(
        'div',
        {
          key: item.id,
          className: 'dshm-hover-soft',
          style: { borderBottom: `1px solid ${T.border1}`, padding: `${space.md}px ${space.xs}px` },
        },
        h(
          'div',
          {
            style: {
              display: 'grid',
              gridTemplateColumns: `auto minmax(0, 1fr) auto`,
              columnGap: space.sm + 2,
              alignItems: 'start',
            },
          },
          h('input', {
            type: 'checkbox',
            checked: Boolean(selected),
            'aria-label': t('selectMeeting'),
            onChange: event => onToggleSelected(item.id, event.target.checked),
            style: { marginTop: 5, accentColor: T.brand },
          }),
          h(
            'div',
            { style: { minWidth: 0 } },
            h(
              'button',
              {
                type: 'button',
                onClick: () => onOpen(item.id),
                title,
                className: 'dshm-btn',
                style: {
                  display: 'block',
                  maxWidth: '100%',
                  textAlign: 'left',
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  font: 'inherit',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  ...serifTitle(type.lg, { textAlign: 'left' }),
                },
              },
              title,
            ),
            h(
              'div',
              {
                style: {
                  ...label2(),
                  ...mono,
                  marginTop: 2,
                  display: 'flex',
                  gap: space.sm,
                  flexWrap: 'wrap',
                  alignItems: 'baseline',
                },
              },
              h('span', null, when.fallback ? when.date : `${when.date} ${when.time}`),
              // The same clock as the masthead: 12:34, or 1:02:03 past an hour.
              item.durationSeconds ? h('span', null, fmtElapsed(item.durationSeconds)) : null,
              h('span', null, t('segments', { n: item.captions })),
              info.project ? h('span', { style: { color: T.label } }, info.project) : null,
            ),
            badges.length > 0 || tags.length > 0
              ? h(
                  'div',
                  { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 } },
                  ...badges.map(([label, note]) => h('span', { key: label, title: note, style: chip('solid') }, label)),
                  ...tags.map(tag => h('span', { key: `tag-${tag}`, style: chip() }, `#${tag}`)),
                )
              : null,
            snippet
              ? h(
                  'div',
                  {
                    style: {
                      ...label2(),
                      marginTop: 6,
                      padding: `${space.xs}px ${space.sm}px`,
                      borderLeft: `2px solid ${COLORS.accentLine}`,
                      color: T.label,
                      lineHeight: 1.6,
                    },
                  },
                  highlightMatches(snippet, query),
                )
              : null,
          ),
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 } },
            actionButton(t('editInfo'), () => onEdit(item), { key: domKey('edit', item.id) }),
            actionButton(t('exportMenu'), () => onToggleExport(item.id), {
              key: domKey('export', item.id),
              title: t('exportMenu'),
              expanded: exportOpen ? 'true' : 'false',
              controls: domKey('export-menu', item.id),
            }),
          ),
        ),
        exportOpen
          ? h(
              'div',
              // A disclosure, not a menu: the toggle carries aria-expanded/aria-controls.
              {
                id: domKey('export-menu', item.id),
                role: 'group',
                'aria-label': t('exportMenu'),
                style: {
                  display: 'flex',
                  gap: 6,
                  flexWrap: 'wrap',
                  padding: `${space.xs}px 0 ${space.xs}px ${space.xl + space.xs}px`,
                },
              },
              ...EXPORT_FORMATS.map(([format, key]) =>
                h(
                  'button',
                  {
                    key: format,
                    type: 'button',
                    className: 'dshm-btn',
                    onClick: () => onExport(item, format),
                    style: { ...btnSecondary(), fontSize: type.xs },
                  },
                  t(key),
                ),
              ),
            )
          : null,
      )
    }
    function LibraryPane({
      t,
      rows,
      snippets,
      query,
      filter,
      onFilter,
      facets,
      searching,
      searchFailed,
      loaded,
      selected,
      onToggleSelected,
      onOpen,
      onEdit,
      exportMenuId,
      onToggleExport,
      onExport,
      editor,
      locale,
    }) {
      const rowWithEditor = item =>
        h(
          React.Fragment,
          { key: item.id },
          h(LibraryRow, {
            t,
            item,
            locale,
            snippet: snippets.get(item.id) ?? null,
            query,
            selected: selected[item.id],
            onToggleSelected,
            onOpen,
            onEdit,
            exportOpen: exportMenuId === item.id,
            onToggleExport,
            onExport,
          }),
          editor && editor.item && editor.item.id === item.id ? h(MeetingInfoEditor, { t, ...editor }) : null,
        )
      return h(
        'div',
        null,
        h(LibraryFilters, {
          t,
          filter,
          onFilter,
          facets,
          searching,
          count: rows?.length ?? 0,
        }),
        filter.from && filter.to && filter.from > filter.to
          ? h(
              'div',
              { role: 'alert', style: { ...label2(), color: T.error, padding: space.md } },
              t('libraryDateOrder'),
            )
          : searchFailed
            ? h(
                'div',
                { role: 'alert', style: { ...label2(), color: T.error, padding: space.md, textAlign: 'center' } },
                t('librarySearchFailed'),
              )
            : // A search in flight with nothing to show yet is still loading, not "no match".
              !loaded || (searching && rows.length === 0)
              ? h('div', { style: { ...label2(), padding: space.xl, textAlign: 'center' } }, t('loading'))
              : rows.length === 0
                ? h(
                    'div',
                    { style: { ...label2(), padding: space.xl, textAlign: 'center', lineHeight: 1.7 } },
                    hasLibraryFilter(filter) ? t('libraryNoMatch') : t('libraryEmpty'),
                  )
                : rows.map(rowWithEditor),
      )
    }
    function MeetingInfoEditor({ t, item, draft, saving, onDraft, onAddTag, onRemoveTag, onSave, onClose }) {
      const fieldStyle = { ...field(), width: '100%' }
      return h(
        'div',
        {
          id: EDITOR_ID,
          role: 'group',
          'aria-label': t('editInfo'),
          style: {
            ...card(),
            margin: `${space.sm}px 0 ${space.md}px`,
            display: 'flex',
            flexDirection: 'column',
            gap: space.sm,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: space.sm } },
          h('span', { style: serifTitle(type.md) }, t('editInfo')),
          h('span', { style: { flex: 1 } }),
          actionButton(t('cancel'), onClose, { key: 'infoCancel' }),
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              onClick: onSave,
              'aria-disabled': saving ? 'true' : undefined,
              style: { ...btnPrimary(), ...(saving ? disabledStyle : {}) },
            },
            saving ? t('saving') : t('save'),
          ),
        ),
        h(
          'label',
          { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: type.xs, color: T.label2 } },
          t('infoTitle'),
          h('input', {
            type: 'text',
            value: draft.title,
            placeholder: t('infoTitlePlaceholder'),
            onChange: event => onDraft({ title: event.target.value }),
            style: { ...fieldStyle, color: T.label, fontFamily: SERIF, fontSize: type.md },
          }),
        ),
        h(
          'label',
          { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: type.xs, color: T.label2 } },
          t('infoProject'),
          h('input', {
            type: 'text',
            value: draft.project,
            placeholder: t('infoProjectPlaceholder'),
            onChange: event => onDraft({ project: event.target.value }),
            style: { ...fieldStyle, color: T.label },
          }),
        ),
        h(
          'div',
          { role: 'group', 'aria-label': t('infoTags'), style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h('span', { style: { fontSize: type.xs, color: T.label2 } }, `${t('infoTags')} · ${t('infoTagsHint')}`),
          h(
            'div',
            {
              className: 'dshm-chipbox',
              style: {
                ...field(),
                display: 'flex',
                flexWrap: 'wrap',
                gap: 4,
                height: 'auto',
                minHeight: 28,
                padding: '3px 6px',
                cursor: 'text',
              },
              onClick: event => {
                const input = event.currentTarget.querySelector('input')
                if (input) input.focus()
              },
            },
            ...draft.tags.map((tag, index) =>
              h(
                'span',
                { key: `${tag}-${index}`, style: { ...chipRemovable(), alignSelf: 'center', maxWidth: '100%' } },
                h('span', { style: chipName() }, tag),
                h(
                  'button',
                  {
                    type: 'button',
                    title: t('removeName'),
                    'aria-label': `${t('removeName')} ${tag}`,
                    onClick: () => onRemoveTag(index),
                    style: {
                      border: 'none',
                      background: 'transparent',
                      color: 'inherit',
                      cursor: 'pointer',
                      font: 'inherit',
                      lineHeight: 1,
                      padding: 0,
                      opacity: 0.7,
                    },
                  },
                  '×',
                ),
              ),
            ),
            h('input', {
              type: 'text',
              value: draft.tagDraft,
              'aria-label': t('infoTags'),
              placeholder: tagsPlaceholder(t, draft.tags.length),
              onChange: event => onDraft({ tagDraft: event.target.value }),
              onKeyDown: event => {
                if (event.nativeEvent && event.nativeEvent.isComposing) return
                if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
                  event.preventDefault()
                  onAddTag()
                } else if (event.key === 'Backspace' && !draft.tagDraft && draft.tags.length > 0) {
                  onRemoveTag(draft.tags.length - 1)
                }
              },
              onBlur: () => onAddTag(),
              style: {
                flex: '1 1 80px',
                minWidth: 60,
                height: 22,
                border: 'none',
                background: 'transparent',
                color: T.label,
                font: 'inherit',
                fontSize: type.sm,
                padding: '0 2px',
              },
            }),
          ),
        ),
        h(
          'label',
          { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: type.xs, color: T.label2 } },
          t('infoNotes'),
          h('textarea', {
            value: draft.notes,
            placeholder: t('infoNotesPlaceholder'),
            rows: 3,
            onChange: event => onDraft({ notes: event.target.value }),
            style: { ...textarea(), width: '100%', color: T.label },
          }),
        ),
      )
    }
    const EDITOR_ID = 'dshm-info-editor'
    const tagsPlaceholder = (t, count) => (count === 0 ? t('infoTagsHint') : t('infoTagsAdd'))
    function SpeakerMenu({
      t,
      menu,
      speakerIds,
      speakerNumbers,
      lookupSpeakerName,
      onClose,
      onAssign,
      onMerge,
      onRename,
    }) {
      if (!menu) return null
      const current = menu.key
      const menuSpeakerIds = speakerIds.filter(id => parseSpeakerRef(id).source === menu.source)
      const labelFor = id => speakerRefLabel(t, id, lookupSpeakerName(id), speakerNumbers)
      const close = onClose
      const menuRow = (label, children) =>
        h(
          'div',
          {
            style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 6 },
          },
          h('span', { style: label2() }, label),
          ...children,
        )
      const chips = menuSpeakerIds.map(id =>
        smallButton(
          id === current ? `[${labelFor(id)}]` : labelFor(id),
          () => onAssign(menu.id, parseSpeakerRef(id).speaker, menu.source),
          domKey('assign', id),
        ),
      )
      return h(
        React.Fragment,
        null,
        h('div', { style: { position: 'fixed', inset: 0, zIndex: 30 }, onMouseDown: close }),
        h(
          'div',
          {
            role: 'dialog',
            'aria-label': current == null ? t('speakerUnknown') : labelFor(current),
            // Focus lives inside the popover while it is open, so Escape reaches it.
            onKeyDown: event => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                close()
              }
            },
            style: {
              position: 'fixed',
              left: menu.x,
              top: menu.y,
              zIndex: 31,
              width: 250,
              padding: `${space.sm}px ${space.md}px ${space.md}px`,
              borderRadius: radius.md,
              fontSize: type.xs,
              lineHeight: 1.5,
              color: T.label,
              background: T.bgOverlay,
              border: `1px solid ${T.border2}`,
              boxShadow: `0 12px 32px ${COLORS.overlayShadow}`,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: space.sm } },
            h('span', { style: serifTitle(type.md) }, current == null ? t('speakerUnknown') : labelFor(current)),
            h('span', { style: { flex: 1 } }),
            h(
              'button',
              {
                type: 'button',
                title: t('close'),
                'aria-label': t('close'),
                autoFocus: true,
                onClick: close,
                style: {
                  border: 'none',
                  background: 'transparent',
                  color: T.label2,
                  cursor: 'pointer',
                  fontSize: 14,
                  padding: 0,
                  lineHeight: 1,
                },
              },
              '×',
            ),
          ),
          current != null
            ? h(
                'div',
                { style: { marginTop: space.xs } },
                smallButton(t('renameSpeaker'), () => onRename(menu.id, current, lookupSpeakerName(current)), 'rename'),
              )
            : null,
          menuRow(t('speakerAssign'), [
            ...chips,
            smallButton(t('speakerNew'), () => onAssign(menu.id, 'new', menu.source), 'new'),
            current != null
              ? smallButton(t('speakerClear'), () => onAssign(menu.id, 'none', menu.source), 'clear')
              : null,
          ]),
          current != null && menuSpeakerIds.filter(id => id !== current).length > 0
            ? menuRow(
                t('speakerMerge', { name: labelFor(current) }),
                menuSpeakerIds
                  .filter(id => id !== current)
                  .map(id => smallButton(labelFor(id), () => onMerge(current, id, menu.source), domKey('merge', id))),
              )
            : null,
        ),
      )
    }
    function MeetingActions({
      t,
      tab,
      state,
      captions,
      recording,
      hasRecut,
      supportsDiarize,
      speakerIds,
      voiceprintCount,
      retranslate,
      retranslateActive,
      targets,
      hasMinutes,
      minutesBusy,
      minutesCancelling,
      onCancelMinutes,
      onDiarize,
      onMatchVoiceprints,
      onAskDeleteDiarization,
      onRefine,
      onRecut,
      recutting,
      onStartRetranslate,
      onCopyTranscript,
      onRequestMinutes,
      onRefreshMinutes,
      onCopyMinutes,
      onBlocked,
    }) {
      const buttons = []
      const btn = (label, onClick, options) => actionButton(label, onClick, { onBlocked, ...options })
      if (tab === 'transcript') {
        const diarizeReason = recording
          ? t('reasonRecording')
          : !supportsDiarize
            ? t('reasonNoDiarization')
            : state.diarizing
              ? t('reasonDiarizing')
              : state.refining
                ? t('reasonRefining')
                : null
        buttons.push(
          btn(speakerIds.length > 0 ? t('diarizeAgain') : t('diarizeNow'), onDiarize, {
            key: 'diarize',
            disabled: diarizeReason !== null,
            reason: diarizeReason,
          }),
        )
        const voiceprintReason = !supportsDiarize
          ? t('reasonNoDiarization')
          : speakerIds.length === 0
            ? t('reasonNeedSpeakers')
            : voiceprintCount === 0
              ? t('voiceprintNoProfiles')
              : recording
                ? t('reasonRecording')
                : state.diarizing
                  ? t('reasonDiarizing')
                  : state.refining
                    ? t('reasonRefining')
                    : recutting
                      ? t('reasonRecutting')
                      : null
        buttons.push(
          btn(t('matchVoiceprints'), onMatchVoiceprints, {
            key: 'matchVoiceprints',
            disabled: voiceprintReason !== null,
            reason: voiceprintReason,
            title: t('matchVoiceprintsHint'),
          }),
        )
        if (!recording && supportsDiarize && speakerIds.length > 0) {
          buttons.push(
            btn(t('diarizeDelete'), onAskDeleteDiarization, {
              key: 'diarizeDelete',
              disabled: state.diarizing,
              reason: state.diarizing ? t('reasonDiarizing') : undefined,
            }),
          )
        }
        const retranslateReason = retranslateActive
          ? t('retranslateAlready')
          : recording
            ? t('reasonRecording')
            : (targets || []).length === 0
              ? t('retranslateNoTargets')
              : null
        buttons.push(
          btn(
            retranslateActive
              ? t('retranslateRunning', { done: retranslate.done || 0, total: retranslate.total || 0 })
              : t('retranslate'),
            () => void onStartRetranslate(),
            {
              key: 'retranslate',
              disabled: retranslateReason !== null,
              reason: retranslateReason,
              title: t('retranslateHint'),
            },
          ),
        )
        if (onCopyTranscript)
          buttons.push(
            btn(t('copyTranscript'), onCopyTranscript, {
              key: 'copyTranscript',
              disabled: captions.length === 0,
              reason: captions.length === 0 ? t('reasonNoCaptions') : undefined,
            }),
          )
      } else if (tab === 'minutes') {
        const generatingMinutes = minutesBusy === true || state.minutesGenerating === true
        const stoppingMinutes = minutesCancelling === true || state.minutesCancelling === true
        if (generatingMinutes) {
          buttons.push(
            btn(stoppingMinutes ? t('minutesStopping') : t('stopMinutes'), onCancelMinutes, {
              key: 'generate',
              disabled: stoppingMinutes,
              reason: stoppingMinutes ? t('minutesStopping') : undefined,
            }),
          )
        } else {
          buttons.push(btn(t('generateMinutes'), onRequestMinutes, { key: 'generate' }))
        }
        buttons.push(btn(t('refresh'), onRefreshMinutes, { key: 'refresh' }))
        buttons.push(
          btn(t('copyMinutes'), onCopyMinutes, {
            key: 'copyMinutes',
            disabled: !hasMinutes,
            reason: !hasMinutes ? t('reasonNoMinutes') : undefined,
          }),
        )
      }
      return buttons
    }
    const NOTICE_STYLE = {
      progress: { color: T.brand },
      success: { color: T.success },
      info: { color: T.label2 },
      warning: { color: T.warn },
      error: { color: T.error },
      confirm: {
        color: T.error,
        padding: `${space.xs + 2}px ${space.md}px`,
        borderRadius: radius.sm,
        background: COLORS.errorBg,
        border: `1px solid ${COLORS.annotationBorder}`,
      },
    }
    function NoticeItem({ t, notice, onDismiss }) {
      const canDismiss = notice.dismissible !== false && notice.tone !== 'progress' && notice.tone !== 'confirm'
      return h(
        'span',
        {
          key: notice.key,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            maxWidth: 520,
            ...NOTICE_STYLE[notice.tone],
          },
        },
        h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' }, title: notice.title }, notice.text),
        ...(notice.actions || []).map(action =>
          actionButton(action.label, action.onClick, { key: action.key ?? action.label, size: 'small' }),
        ),
        canDismiss
          ? h(
              'button',
              {
                type: 'button',
                title: t('dismissNotice'),
                'aria-label': t('dismissNotice'),
                onClick: () => onDismiss(notice),
                style: {
                  border: 'none',
                  background: 'transparent',
                  color: 'inherit',
                  cursor: 'pointer',
                  fontSize: 14,
                  lineHeight: 1,
                  padding: 0,
                  opacity: 0.7,
                },
              },
              '×',
            )
          : null,
      )
    }
    function StatusStrip({ t, notices, onDismiss }) {
      if (notices.length === 0) return null
      return h(
        'div',
        {
          role: 'status',
          'aria-live': 'polite',
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: space.sm + 2,
            rowGap: 4,
            flexWrap: 'wrap',
            padding: `${space.xs + 2}px ${space.lg}px`,
            borderBottom: `1px solid ${T.border1}`,
            background: T.bgLayer1,
            fontSize: type.xs,
            lineHeight: 1.6,
          },
        },
        ...notices.map(notice => h(NoticeItem, { key: notice.key, t, notice, onDismiss })),
      )
    }
    function MeetingActionBar({ context, actions, search }) {
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: space.xs + 2,
            flexWrap: 'wrap',
            padding: `${space.xs + 2}px ${space.lg}px`,
            borderBottom: `1px solid ${T.border1}`,
            minWidth: 0,
          },
        },
        ...context,
        // `actions` is one element (a tab's action component) or an array (the
        // library batch), so it is rendered as a child rather than spread.
        context.length > 0 && actions ? divider() : null,
        actions,
        // Search takes the width left over and wraps to its own line rather than
        // squeezing the actions; the cap keeps a wide pane from stretching it.
        search
          ? h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'flex-end',
                  flex: '1 1 220px',
                  minWidth: 0,
                  maxWidth: 420,
                  marginLeft: 'auto',
                },
              },
              search,
            )
          : null,
      )
    }
    function MeetingSearchBox({ t, search, query, occurrences, safeMatchIndex, onSearch, onStep }) {
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: space.xs + 2,
            flexWrap: 'wrap',
            flex: '1 1 180px',
            minWidth: 0,
            maxWidth: 420,
          },
        },
        h('input', {
          type: 'search',
          value: search,
          placeholder: t('searchPlaceholder'),
          'aria-label': t('searchPlaceholder'),
          onChange: event => onSearch(event.target.value),
          onKeyDown: event => {
            if (event.nativeEvent && event.nativeEvent.isComposing) return
            if (event.key === 'Enter') {
              event.preventDefault()
              onStep(event.shiftKey ? -1 : 1)
            }
            if (event.key === 'Escape') onSearch('')
          },
          style: { ...field(), flex: '1 1 120px', width: 'auto', minWidth: 0, height: 26 },
        }),
        query
          ? h(
              'span',
              { style: { ...label2(), ...mono, whiteSpace: 'nowrap', flexShrink: 0 } },
              occurrences.length > 0 ? safeMatchIndex + 1 + '/' + occurrences.length : t('searchNoMatch'),
            )
          : null,
        query
          ? actionButton('◀', () => onStep(-1), {
              key: 'prev',
              size: 'small',
              title: t('searchPrev'),
              ariaLabel: t('searchPrev'),
            })
          : null,
        query
          ? actionButton('▶', () => onStep(1), {
              key: 'next',
              size: 'small',
              title: t('searchNext'),
              ariaLabel: t('searchNext'),
            })
          : null,
        query
          ? actionButton('×', () => onSearch(''), {
              key: 'clear',
              size: 'small',
              title: t('searchClear'),
              ariaLabel: t('searchClear'),
            })
          : null,
      )
    }
    const mastheadChip = (label, title) => h('span', { title, style: chip() }, label)
    const PAGE_TABS = ['transcript', 'minutes', 'notes', 'library']
    const SETTINGS_TABS = ['general', 'minutes', 'translate', 'speakers', 'audio']
    function MeetingMasthead({
      t,
      tab,
      onSelectTab,
      recording,
      elapsed,
      statusText,
      statusTone,
      title,
      titleNote,
      tracks,
      captionCount,
      engineBadge,
      hasRefined,
      showRefined,
      onSetShowRefined,
      onStart,
      onStop,
      startReason,
      stopReason,
      onBlocked,
      onOpenSettings,
      settingsButtonRef,
      importProgress,
      onImport,
      tabs = PAGE_TABS,
      split = false,
    }) {
      const blocked = recording ? stopReason !== null : startReason !== null
      const reason = blocked ? (recording ? stopReason : startReason) : null
      const reasonId = reason ? 'dshm-reason-record' : undefined
      return h(
        'div',
        {
          style: {
            padding: `${space.md}px ${space.lg}px 0`,
            borderBottom: `1px solid ${T.border1}`,
            minWidth: 0,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              columnGap: space.sm,
              rowGap: space.xs,
              minWidth: 0,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                gap: space.sm,
                flex: '0 1 auto',
                minWidth: 0,
                fontSize: type.xs,
                color: T.label2,
                lineHeight: 1.6,
              },
            },
            statusDot(recording ? ACCENT : statusTone === 'error' ? T.error : T.idle, recording),
            h('span', { style: { color: recording ? COLORS.accentText : T.label2 } }, statusText),
            recording && elapsed != null ? h('span', { style: { ...mono, color: T.label } }, elapsed) : null,
          ),
          h(
            'h2',
            {
              title,
              style: {
                display: 'block',
                margin: 0,
                flex: '1 1 140px',
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                ...serifTitle(type.lg),
              },
            },
            title,
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                gap: space.xs,
                flexWrap: 'wrap',
                flex: '0 1 auto',
                minWidth: 0,
                maxWidth: '100%',
                marginLeft: 'auto',
              },
            },
            // The refined-text switch exists only once there is refined text to show.
            hasRefined
              ? h(
                  'button',
                  {
                    type: 'button',
                    'aria-pressed': showRefined ? 'true' : 'false',
                    title: t('showRefined'),
                    onClick: () => onSetShowRefined(!showRefined),
                    className: 'dshm-btn',
                    style: {
                      ...chip(showRefined ? 'accent' : 'idle'),
                      cursor: 'pointer',
                      font: 'inherit',
                      height: 22,
                      flexShrink: 0,
                    },
                  },
                  t('showRefined'),
                )
              : null,
            // An imported recording goes through the same pipeline as the microphone;
            // while one streams in, the masthead says so instead of offering Start.
            importProgress
              ? h(
                  'span',
                  { style: { ...label2(), minWidth: 0, overflowWrap: 'anywhere' } },
                  t('importing', {
                    index: importProgress.index ?? 1,
                    count: importProgress.count ?? 1,
                    name: importProgress.name,
                    pct: Math.round((importProgress.sent / Math.max(1, importProgress.total)) * 100),
                  }),
                )
              : recording
                ? null
                : h(
                    'label',
                    {
                      className: 'dshm-btn',
                      title: t('importHint'),
                      style: {
                        ...btnSecondary(),
                        height: 32,
                        display: 'inline-flex',
                        alignItems: 'center',
                        cursor: 'pointer',
                        flexShrink: 0,
                      },
                    },
                    t('importAudio'),
                    h('input', {
                      type: 'file',
                      multiple: true,
                      accept: 'audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac',
                      style: { display: 'none' },
                      'aria-label': t('importAudio'),
                      onChange: event => {
                        const files = event.target.files ? Array.from(event.target.files) : []
                        event.target.value = ''
                        if (files.length > 0 && onImport) void onImport(files)
                      },
                    }),
                  ),
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                title: reason ?? undefined,
                'aria-disabled': blocked ? 'true' : undefined,
                'aria-describedby': reasonId,
                onClick: blocked
                  ? reason && onBlocked
                    ? () => onBlocked(reason)
                    : undefined
                  : recording
                    ? onStop
                    : onStart,
                style: {
                  ...(recording
                    ? { ...btnSecondary(), height: 32, borderColor: COLORS.accentLine, color: COLORS.accentText }
                    : { ...btnPrimary(), height: 32 }),
                  flexShrink: 0,
                },
              },
              // Start carries a filled dot; Stop an outlined one with the accent dot inside.
              h('span', {
                'aria-hidden': true,
                style: {
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  boxSizing: 'border-box',
                  background: recording ? ACCENT : 'currentColor',
                },
              }),
              t(recording ? 'stop' : 'start'),
              reasonId ? h('span', { id: reasonId, style: visuallyHidden }, reason) : null,
            ),
            h(
              'button',
              {
                type: 'button',
                ref: settingsButtonRef,
                className: 'dshm-btn',
                title: t('settings'),
                onClick: onOpenSettings,
                style: { ...textButton(), flexShrink: 0 },
              },
              t('settings'),
            ),
          ),
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              columnGap: space.sm,
              rowGap: space.xs,
              marginTop: space.xs,
              minWidth: 0,
            },
          },
          h(
            'div',
            {
              role: 'tablist',
              'aria-label': t('meetingTitle'),
              onKeyDown: tablistKeys(tabs, onSelectTab),
              style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', minWidth: 0 },
            },
            ...tabs.map(value =>
              pageTabButton({
                label: t(split && value === 'transcript' ? 'tabMeeting' : value),
                value,
                active: tab === value,
                onSelect: onSelectTab,
              }),
            ),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                gap: 6,
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'flex-end',
                minWidth: 0,
                marginLeft: 'auto',
              },
            },
            titleNote ? mastheadChip(titleNote) : null,
            ...(tracks || []).map(track =>
              mastheadChip(
                t(track === 'mic' ? 'sourceMic' : 'audioSystem'),
                t(track === 'mic' ? 'trackMicTitle' : 'trackSystemTitle'),
              ),
            ),
            mastheadChip(t('segments', { n: captionCount })),
            engineBadge ? mastheadChip(engineBadge.label, engineBadge.title) : null,
          ),
        ),
      )
    }
    function PageFooter({ t, state, settings }) {
      const status = state.overlay?.status
      const enabled = settings?.overlayEnabled !== false
      const problem = status === 'failed' || status === 'unavailable'
      const overlayKey = !enabled
        ? 'overlayOff'
        : status === 'unavailable'
          ? 'overlayUnavailable'
          : status === 'failed'
            ? 'overlayFailed'
            : status === 'starting'
              ? 'overlayStarting'
              : status === 'running'
                ? 'overlayRunning'
                : state.status === 'recording'
                  ? 'overlayStarting'
                  : 'overlayStandby'
      return h(
        'div',
        {
          style: {
            padding: `${space.xs + 2}px ${space.lg}px`,
            borderTop: `1px solid ${T.border1}`,
            fontSize: type.xs,
            color: T.label2,
            display: 'flex',
            gap: space.md,
            background: T.sidebarFill,
            ...mono,
          },
        },
        h('span', null, t('engineLabel', { port: PORT })),
        state.dir
          ? h(
              'span',
              { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
              String(state.dir).split(/[\\/]/).pop(),
            )
          : null,
        h(
          'span',
          {
            role: 'status',
            title: state.overlay?.reason,
            style: { marginLeft: 'auto', color: problem && settings?.overlayEnabled !== false ? T.error : undefined },
          },
          t(overlayKey),
        ),
      )
    }
    function SettingsDialog({
      t,
      settings,
      settingsTab,
      onSelectTab,
      onClose,
      state,
      targets,
      onToggleTarget,
      onPatch,
      downloadNote,
      onDownload,
      nameBook,
      onRemoveName,
      speakerIds,
      speakerNumbers,
      lookupSpeakerName,
      speakerCountText,
      onMergeSpeaker,
      onRememberVoice,
      voiceprintProfiles,
      modelInstalled,
      recognitionTest,
      recognitionCatalog,
      onTestRecognition,
    }) {
      const tabs = SETTINGS_TABS.map(id => [id, t(`tab${id[0].toUpperCase()}${id.slice(1)}`)])
      return h(
        'div',
        {
          style: {
            position: 'absolute',
            inset: 0,
            zIndex: 20,
            background: 'color-mix(in srgb, CanvasText 32%, transparent)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: space.md,
          },
          onMouseDown: event => {
            if (event.target === event.currentTarget) onClose()
          },
          role: 'presentation',
        },
        h(
          'div',
          {
            style: {
              width: 'min(640px, 100%)',
              maxHeight: '100%',
              display: 'flex',
              flexDirection: 'column',
              background: T.bgOverlay,
              color: T.label,
              border: `1px solid ${T.border2}`,
              borderRadius: radius.lg,
              boxShadow: `0 16px 40px ${COLORS.overlayShadow}`,
              overflow: 'hidden',
            },
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('settings'),
            onKeyDown: event => {
              if (event.key === 'Escape') onClose()
              else trapTabKey(event)
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: space.md,
                padding: `${space.lg}px ${space.xl}px ${space.sm}px`,
              },
            },
            h('span', { style: serifTitle(type.xl) }, t('settings')),
            h('span', { style: { flex: 1 } }),
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                autoFocus: true,
                onClick: onClose,
                style: btnSecondary(),
              },
              t('close'),
            ),
          ),
          h(
            'div',
            {
              role: 'tablist',
              'aria-label': t('settings'),
              onKeyDown: tablistKeys(
                tabs.map(([id]) => id),
                onSelectTab,
              ),
              style: {
                display: 'flex',
                flexWrap: 'wrap',
                padding: `0 ${space.xl}px`,
                borderBottom: `1px solid ${T.border1}`,
              },
            },
            ...tabs.map(([id, label]) =>
              settingsTabButton({ id, label, active: settingsTab === id, onSelect: onSelectTab }),
            ),
          ),
          h(
            'div',
            {
              style: {
                padding: `${space.xs}px ${space.xl}px ${space.xl}px`,
                overflowY: 'auto',
                minHeight: 280,
                fontSize: type.sm,
                lineHeight: 1.55,
              },
            },
            settingsTab === 'general'
              ? h(SettingsGeneral, {
                  t,
                  settings,
                  state,
                  onPatch,
                  recognitionTest,
                  recognitionCatalog,
                  onTestRecognition,
                  targets,
                  onToggleTarget,
                })
              : null,
            settingsTab === 'recognition'
              ? h(
                  React.Fragment,
                  null,
                  h(SettingsRecognition, {
                    t,
                    settings,
                    state,
                    onPatch,
                    recognitionTest,
                    recognitionCatalog,
                    onTestRecognition,
                  }),
                  // The second half of the engine page lives only here.
                  h(SettingsRecognitionMore, { t, settings, onPatch }),
                )
              : null,
            settingsTab === 'models'
              ? h(SettingsModels, { t, settings, state, onPatch, downloadNote, onDownload, modelInstalled })
              : null,
            settingsTab === 'audio' ? h(SettingsAudio, { t, settings, state, onPatch }) : null,
            settingsTab === 'minutes' ? h(SettingsMinutes, { t, settings, state, onPatch }) : null,
            settingsTab === 'translate'
              ? h(SettingsTranslate, { t, settings, state, targets, onToggleTarget, onPatch })
              : null,
            settingsTab === 'ai' ? h(SettingsAi, { t, settings, state, onPatch }) : null,
            settingsTab === 'overlay' ? h(SettingsOverlay, { t, settings, onPatch }) : null,
            settingsTab === 'speakers'
              ? h(SettingsSpeakers, {
                  t,
                  settings,
                  onPatch,
                  nameBook,
                  onRemoveName,
                  speakerIds,
                  speakerNumbers,
                  lookupSpeakerName,
                  speakerCountText,
                  onMergeSpeaker,
                  onRememberVoice,
                  voiceprintProfiles,
                })
              : null,
          ),
        ),
      )
    }
    function SettingsRecognition({
      t,
      settings,
      state,
      onPatch,
      recognitionTest,
      recognitionCatalog,
      onTestRecognition,
    }) {
      const engine = settings.asrEngine === 'openai-http' ? 'openai-http' : 'sensevoice'
      const remoteReady = /^https?:\/\//i.test(String(settings.asrBaseUrl ?? '').trim())
      const discovered = []
      const seenModels = new Set()
      for (const model of Array.isArray(recognitionCatalog?.models) ? recognitionCatalog.models : []) {
        const id = String(model?.id ?? model?.model ?? '').trim()
        if (!id || seenModels.has(id)) continue
        seenModels.add(id)
        discovered.push({ id, kind: String(model?.model_type ?? '').toLowerCase() })
      }
      discovered.sort(
        (a, b) =>
          Number(/asr|whisper|stt|speech/i.test(b.id) || b.kind === 'audio_stt') -
          Number(/asr|whisper|stt|speech/i.test(a.id) || a.kind === 'audio_stt'),
      )
      if (remoteReady && !seenModels.has('')) {
        discovered.unshift({ id: '', kind: 'auto' })
        seenModels.add('')
      }
      if (settings.asrModel && !seenModels.has(settings.asrModel)) {
        discovered.unshift({ id: settings.asrModel, kind: 'configured' })
        seenModels.add(settings.asrModel)
      }
      const localOption = 'local:sensevoice'
      const remoteValue = id => 'remote:' + id
      const selectedRecognition = engine === 'openai-http' ? remoteValue(settings.asrModel ?? '') : localOption
      const status = state.recognition
      const statusText = status
        ? status.ready
          ? t('recognitionReady')
          : status.reason === 'no-vad'
            ? t('reasonNoVadModel')
            : status.reason === 'no-url'
              ? t('reasonNoAsrUrl')
              : t('reasonNoCoreModel')
        : null
      const test = recognitionTest?.result ?? null
      for (const model of test?.ok && Array.isArray(test.models) ? test.models : []) {
        const id = String(model?.id ?? '').trim()
        if (!id || seenModels.has(id)) continue
        discovered.push({ id, kind: String(model?.model_type ?? '').toLowerCase() })
        seenModels.add(id)
      }
      const testing = recognitionTest?.testing === true
      const fieldValue = (id, fallback2) => {
        const node = typeof document !== 'undefined' ? document.getElementById(id) : null
        const value = node && typeof node.value === 'string' ? node.value.trim() : ''
        return value || fallback2
      }
      return h(
        React.Fragment,
        null,
        section(t('engineSection')),
        settingRow(
          t('quickModelLabel'),
          h(
            'select',
            {
              id: 'dshm-asr-model-picker',
              value: selectedRecognition,
              'aria-label': t('quickModelLabel'),
              title: t('quickModelHint'),
              onChange: event => {
                const next = event.target.value
                if (next === localOption) void onPatch({ asrEngine: 'sensevoice' })
                else if (next.startsWith('remote:') && remoteReady)
                  void onPatch({ asrEngine: 'openai-http', asrModel: next.slice('remote:'.length) })
              },
              style: { ...field(), width: '100%', maxWidth: 440 },
            },
            h('option', { value: localOption, style: optionStyle }, t('engineLocal')),
            ...(remoteReady || engine === 'openai-http'
              ? (remoteReady ? discovered : [{ id: settings.asrModel ?? '', kind: 'configured' }]).map(model =>
                  h(
                    'option',
                    { key: remoteValue(model.id), value: remoteValue(model.id), style: optionStyle },
                    model.id
                      ? model.id +
                          (model.kind &&
                          model.kind !== 'configured' &&
                          model.kind !== 'audio_stt' &&
                          !/asr|whisper|stt|speech/i.test(model.id)
                            ? ` · ${model.kind}`
                            : '')
                      : t('engineModelAuto'),
                  ),
                )
              : []),
          ),
          { hint: t('quickModelHint') },
        ),
        statusText
          ? h(
              'div',
              {
                role: 'status',
                style: {
                  ...label2(),
                  margin: `${space.xs}px 0 ${space.sm}px ${space.xl}px`,
                  color: status.ready ? T.success : T.warn,
                },
              },
              t('recognitionStatus', { status: statusText }),
            )
          : null,
        h(
          React.Fragment,
          null,
          h(
            'div',
            { style: { margin: `${space.md}px 0 ${space.xs}px`, fontWeight: 600, color: T.label } },
            t('engineHttp'),
          ),
          h('div', { style: { ...label2(), marginBottom: space.sm } }, t('engineHttpHint')),
          settingRow(
            t('engineBaseUrl'),
            h('input', {
              id: 'dshm-asr-base-url',
              type: 'url',
              defaultValue: settings.asrBaseUrl ?? '',
              placeholder: 'http://127.0.0.1:8000',
              'aria-label': t('engineBaseUrl'),
              spellCheck: false,
              onBlur: event => void onPatch({ asrBaseUrl: event.target.value.trim() }),
              style: { ...field(), width: '100%', color: T.label },
            }),
            { hint: t('engineBaseUrlHint') },
          ),
          settingRow(
            t('engineModel'),
            h('input', {
              key: 'dshm-asr-model-' + (settings.asrModel ?? ''),
              id: 'dshm-asr-model',
              list: 'dshm-asr-model-options',
              type: 'text',
              defaultValue: settings.asrModel ?? '',
              placeholder: t('engineModelPlaceholder'),
              'aria-label': t('engineModel'),
              spellCheck: false,
              onBlur: event => {
                const asrModel = event.target.value.trim()
                void onPatch({ asrModel, ...(asrModel ? { asrEngine: 'openai-http' } : {}) })
              },
              onKeyDown: event => {
                if (event.key !== 'Enter') return
                const node = event.currentTarget
                if (node && typeof node.blur === 'function') node.blur()
              },
              style: { ...field(), width: '100%', color: T.label },
            }),
          ),
          h(
            'datalist',
            { id: 'dshm-asr-model-options' },
            ...discovered.map(model => h('option', { key: model.id, value: model.id })),
          ),
          settingRow(
            t('engineTimeout'),
            numberInput(
              settings.asrTimeoutSeconds ?? 60,
              5,
              5,
              600,
              value => void onPatch({ asrTimeoutSeconds: value }),
            ),
            { hint: t('engineTimeoutHint') },
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: space.sm, marginBottom: space.xs } },
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                'aria-disabled': testing ? 'true' : undefined,
                onClick: testing
                  ? undefined
                  : () =>
                      onTestRecognition(
                        fieldValue('dshm-asr-base-url', settings.asrBaseUrl),
                        fieldValue('dshm-asr-model', settings.asrModel),
                      ),
                style: { ...btnSecondary(), ...(testing ? disabledStyle : {}) },
              },
              testing ? t('testing') : t('testConnection'),
            ),
          ),
          test
            ? h(
                'div',
                {
                  role: 'status',
                  'aria-live': 'polite',
                  style: {
                    ...card(),
                    marginTop: space.xs,
                    marginBottom: space.md,
                    fontSize: type.xs,
                    lineHeight: 1.6,
                    borderColor: test.ok ? COLORS.verifiedBorder : COLORS.annotationBorder,
                  },
                },
                test.ok
                  ? h(
                      React.Fragment,
                      null,
                      h(
                        'div',
                        { style: { color: T.success, fontWeight: 600 } },
                        test.picked
                          ? t('testOk', { ms: test.ms, model: test.picked })
                          : t('testOkNoPick', { ms: test.ms }),
                      ),
                      // The server's catalogue as chips; the one that would be picked is accented.
                      (test.models ?? []).length > 0
                        ? h(
                            'div',
                            { style: { marginTop: space.xs } },
                            h('div', { style: label2() }, t('testModels')),
                            h(
                              'div',
                              { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 } },
                              ...test.models.map(model =>
                                h(
                                  'span',
                                  {
                                    key: model.id,
                                    title: model.model_type || undefined,
                                    'data-picked': model.id === test.picked ? 'true' : undefined,
                                    style: chip(model.id === test.picked ? 'accent' : 'idle'),
                                  },
                                  model.id,
                                ),
                              ),
                            ),
                          )
                        : null,
                    )
                  : h(
                      React.Fragment,
                      null,
                      h('div', { style: { color: T.error, fontWeight: 600 } }, t('testFailed')),
                      // The raw error stays visible: it is what the server actually said.
                      h('div', { style: { ...label2(), ...mono, marginTop: 2, wordBreak: 'break-word' } }, test.error),
                    ),
              )
            : null,
        ),
      )
    }
    function SettingsRecognitionMore({ t, settings, onPatch }) {
      return h(
        React.Fragment,
        null,
        section(t('refineSection')),
        toggleRow(t('refineLabel'), settings.refine === true, value => void onPatch({ refine: value })),
        h('div', { style: { ...label2(), marginLeft: space.xl, marginBottom: space.sm } }, t('refineSettingHint')),
        settingRow(
          t('refineMax'),
          numberInput(settings.refineMaxMinutes ?? 30, 1, 5, 240, value => void onPatch({ refineMaxMinutes: value })),
        ),
        promptField(t, {
          label: t('refinePromptLabel'),
          note: t('refinePromptHint'),
          placeholder: t('refinePromptPlaceholder'),
          value: settings.refinePrompt,
          settingKey: 'refinePrompt',
          onPatch,
        }),
        section(t('advancedGroup')),
        settingRow(
          t('meetingLanguage'),
          h(
            'select',
            {
              value: settings.meetingLanguage || 'auto',
              'aria-label': t('meetingLanguage'),
              onChange: event => void onPatch({ meetingLanguage: event.target.value }),
              style: { ...field(), maxWidth: 220 },
            },
            languageOptions(t('meetingLanguageAuto')),
          ),
        ),
        settingRow(
          t('threadsLabel'),
          numberInput(settings.threads ?? 14, 1, 1, 32, value => void onPatch({ threads: value })),
          { hint: t('threadsHint') },
        ),
      )
    }
    function SettingsModels({ t, settings, state, onPatch, downloadNote, onDownload, modelInstalled }) {
      const progress =
        state.download && state.download.active
          ? state.download.total > 0
            ? Math.round((state.download.received / state.download.total) * 100) + '%'
            : Math.max(0, Math.round(state.download.received / 1024 / 1024)) + ' MB'
          : null
      const offline = state.status === 'offline'
      const canRecut = !state.support || state.support.recut !== false
      const canDiarize = !state.support || state.support.recut !== false
      const httpEngine = state.recognition?.engine === 'openai-http'
      const coreInstalled = httpEngine
        ? state.recognition
          ? state.recognition.reason !== 'no-vad'
          : modelInstalled('core')
        : modelInstalled('core')
      return h(
        React.Fragment,
        null,
        section(t('modelsTitle')),
        modelRow({
          t,
          modelKey: 'core',
          label: t('modelCore'),
          note: httpEngine ? t('modelCoreVadHint') : null,
          size: httpEngine ? '2 MB' : '232 MB',
          installed: coreInstalled,
          offline,
          onDownload,
        }),
        canDiarize
          ? modelRow({
              t,
              modelKey: 'diarization',
              label: t('modelDiarization'),
              size: '34 MB + ONNX Runtime',
              installed: modelInstalled('diarization'),
              offline,
              onDownload,
            })
          : null,
        canRecut
          ? modelRow({
              t,
              modelKey: 'segmentation',
              label: t('modelSegmentation'),
              size: '116 MB',
              installed: modelInstalled('segmentation'),
              offline,
              onDownload,
            })
          : null,
        progress !== null
          ? h(
              'div',
              { style: { ...label2(), ...mono, marginTop: space.sm } },
              `${t('downloading')} ${state.download.label || ''} ${progress}`,
            )
          : null,
        downloadNote
          ? h('div', { role: 'alert', style: { fontSize: type.xs, color: T.error, marginTop: space.xs } }, downloadNote)
          : null,
      )
    }
    function useImport(t, startMeeting, onError) {
      const [progress, setProgress] = React.useState(null)
      const settled = async () => {
        try {
          const state = await getJson('/state')
          return state && state.status !== 'recording' && !state.diarizing && !state.refining && !state.recutting
        } catch {
          return false
        }
      }
      const streamOne = async file => {
        try {
          const AudioContextClass = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)
          const Offline = typeof window !== 'undefined' && window.OfflineAudioContext
          if (!AudioContextClass || !Offline) throw new Error('this page cannot decode audio')
          const context = new AudioContextClass()
          let samples
          try {
            const decoded = await context.decodeAudioData(await file.arrayBuffer())
            const offline = new Offline(1, Math.max(1, Math.ceil(decoded.duration * 16000)), 16000)
            const source = offline.createBufferSource()
            source.buffer = decoded
            source.connect(offline.destination)
            source.start(0)
            samples = (await offline.startRendering()).getChannelData(0)
          } finally {
            void context.close()
          }
          await startMeeting()
          const token = await getEngineToken()
          const socket = new WebSocket(`${WS_ORIGIN}/ingest?token=${encodeURIComponent(token)}`)
          await new Promise((resolve, reject) => {
            socket.onopen = resolve
            socket.onerror = () => reject(new Error('the engine refused the audio stream'))
          })
          // The engine asks the sender to wait while the recogniser is behind,
          // so a file streamed faster than it can transcribe does not pile up
          // inside the engine. Everything else this socket carries is a caption
          // broadcast the import has no use for.
          let sending = true
          let resume = null
          const waitForGoAhead = () =>
            new Promise(resolve => {
              resume = resolve
            })
          const wake = () => {
            const waiting = resume
            resume = null
            if (waiting) waiting()
          }
          socket.onmessage = event => {
            let message
            try {
              message = JSON.parse(String(event.data))
            } catch {
              return
            }
            if (!message || message.type !== 'flow') return
            sending = message.running !== false
            if (sending) wake()
          }
          // A socket that closes while the sender waits must not wait forever.
          socket.onclose = () => {
            sending = true
            wake()
          }
          socket.send(JSON.stringify({ type: 'meta', name: file.name }))
          const chunk = 16000
          const bytes = new Int16Array(chunk)
          for (let at = 0; at < samples.length; at += chunk) {
            while (!sending) await waitForGoAhead()
            if (socket.readyState !== 1) throw new Error('the engine closed the audio stream')
            const slice = samples.subarray(at, Math.min(samples.length, at + chunk))
            for (let i = 0; i < slice.length; i++) {
              bytes[i] = Math.max(-32768, Math.min(32767, Math.round(slice[i] * 32767)))
            }
            socket.send(bytes.buffer.slice(0, slice.length * 2))
            while (socket.bufferedAmount > 4 << 20) await new Promise(resolve => setTimeout(resolve, 20))
            if ((at / chunk) % 10 === 0)
              setProgress(current => (current ? { ...current, sent: at, total: samples.length } : current))
            await new Promise(resolve => setTimeout(resolve, 0))
          }
          setProgress(current => (current ? { ...current, sent: samples.length, total: samples.length } : current))
          socket.send(JSON.stringify({ type: 'stop' }))
          await new Promise(resolve => setTimeout(resolve, 300))
          socket.close()
        } catch (error) {
          try {
            await postControl('/stop')
          } catch {}
          onError(t('importFailed', { name: file.name, reason: String((error && error.message) || error) }))
        }
      }
      const run = async files => {
        const list = Array.from(files || []).filter(file => file && typeof file.arrayBuffer === 'function')
        for (const [index, file] of list.entries()) {
          setProgress({ name: file.name, sent: 0, total: 1, index: index + 1, count: list.length })
          await streamOne(file)
          await new Promise(resolve => setTimeout(resolve, 1500))
          for (let wait = 0; wait < 600 && !(await settled()); wait++) {
            await new Promise(resolve => setTimeout(resolve, 1000))
          }
        }
        setProgress(null)
      }
      return { progress, run }
    }
    function SettingsGeneral({
      t,
      settings,
      state,
      onPatch,
      recognitionTest,
      recognitionCatalog,
      onTestRecognition,
      targets,
      onToggleTarget,
    }) {
      const pickFolder = async key => {
        const picker = hostCtx && hostCtx.uiWorkspace && hostCtx.uiWorkspace.pickDirectory
        if (typeof picker !== 'function') return
        const picked = await picker.call(hostCtx.uiWorkspace)
        if (typeof picked === 'string' && picked) void onPatch({ [key]: picked })
      }
      return h(
        React.Fragment,
        null,
        h(SettingsSources, { t, settings, state, onPatch }),
        h(SettingsRecognition, { t, settings, state, onPatch, recognitionTest, recognitionCatalog, onTestRecognition }),
        settingRow(
          t('meetingLanguage'),
          h(
            'select',
            {
              value: settings.meetingLanguage || 'auto',
              'aria-label': t('meetingLanguage'),
              onChange: event => void onPatch({ meetingLanguage: event.target.value }),
              style: { ...field(), maxWidth: 220 },
            },
            languageOptions(t('meetingLanguageAuto')),
          ),
        ),
        h('div', { style: hint() }, t('meetingLanguageHint')),
        section(t('minutesSection')),
        toggleRow(t('autoMinutes'), settings.autoMinutes !== false, value => void onPatch({ autoMinutes: value }), {
          margin: `${space.sm}px 0`,
        }),
        state.llmRoutes && state.llmRoutes.length > 0
          ? settingRow(
              t('minutesModel'),
              modelSelect({
                t,
                value: settings.minutesModel || 'auto',
                settingKey: 'minutesModel',
                routes: state.llmRoutes,
                onPatch,
              }),
            )
          : null,
        section(t('translateSection')),
        toggleRow(
          t('translateEnabled'),
          targets.length > 0,
          value => {
            void onPatch({ translateTo: value ? nextTranslationTargets(settings, state) : [] })
          },
          { margin: `${space.sm}px 0` },
        ),
        h('div', { style: { ...label2(), marginBottom: space.sm } }, t('translateToggleHint')),
        h(
          'div',
          { style: { display: 'flex', gap: 6, flexWrap: 'wrap', margin: `${space.sm}px 0` } },
          ...LANGS.map(lang => {
            const on = targets.includes(lang.code)
            return h(
              'button',
              {
                key: lang.code,
                type: 'button',
                'aria-pressed': on ? 'true' : 'false',
                onClick: () => onToggleTarget(lang.code),
                className: 'dshm-btn',
                style: {
                  ...chip(on ? 'accent' : 'idle'),
                  cursor: 'pointer',
                  font: 'inherit',
                  height: 24,
                  padding: '0 10px',
                },
              },
              lang.name,
            )
          }),
        ),
        section(t('folderSection')),
        settingRow(
          t('meetingsDirLabel'),
          h(
            'div',
            { style: { display: 'flex', gap: space.xs, alignItems: 'center', flex: 1, minWidth: 0 } },
            h('input', {
              type: 'text',
              defaultValue: settings.meetingsDir || '',
              placeholder: t('meetingsDirPlaceholder'),
              'aria-label': t('meetingsDirLabel'),
              spellCheck: false,
              onBlur: event => {
                const value = event.target.value.trim()
                if (value !== (settings.meetingsDir || '')) void onPatch({ meetingsDir: value })
              },
              style: { ...field(), flex: 1, minWidth: 0 },
            }),
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                style: btnSecondary(),
                onClick: () => void pickFolder('meetingsDir'),
              },
              t('pickDirectory'),
            ),
          ),
        ),
        h('div', { style: hint() }, t('meetingsDirHint')),
        settingRow(
          t('minutesDirLabel'),
          h(
            'div',
            { style: { display: 'flex', gap: space.xs, alignItems: 'center', flex: 1, minWidth: 0 } },
            h('input', {
              type: 'text',
              defaultValue: settings.minutesDir || '',
              placeholder: t('minutesDirPlaceholder'),
              'aria-label': t('minutesDirLabel'),
              spellCheck: false,
              onBlur: event => {
                const value = event.target.value.trim()
                if (value !== (settings.minutesDir || '')) void onPatch({ minutesDir: value })
              },
              style: { ...field(), flex: 1, minWidth: 0 },
            }),
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                style: btnSecondary(),
                onClick: () => void pickFolder('minutesDir'),
              },
              t('pickDirectory'),
            ),
          ),
        ),
        h('div', { style: hint() }, t('minutesDirHint')),
        toggleRow(
          t('autoClassifyLabel'),
          settings.autoClassify !== false,
          value => void onPatch({ autoClassify: value }),
          {
            margin: `${space.sm}px 0 0`,
          },
        ),
        h('div', { style: hint() }, t('autoClassifyHint')),
      )
    }
    function SettingsMinutes({ t, settings, state, onPatch }) {
      return h(
        React.Fragment,
        null,
        toggleRow(t('autoMinutes'), settings.autoMinutes !== false, value => void onPatch({ autoMinutes: value }), {
          margin: `${space.sm}px 0 ${space.md}px`,
        }),
        settingRow(
          t('minutesLanguage'),
          h(
            'select',
            {
              value: settings.minutesLanguage || 'auto',
              'aria-label': t('minutesLanguage'),
              onChange: event => void onPatch({ minutesLanguage: event.target.value }),
              style: { ...field(), maxWidth: 220 },
            },
            languageOptions(t('autoLanguage')),
          ),
        ),
        state.llmRoutes && state.llmRoutes.length > 0
          ? h(
              React.Fragment,
              null,
              settingRow(
                t('minutesModel'),
                modelSelect({
                  t,
                  value: settings.minutesModel || 'auto',
                  settingKey: 'minutesModel',
                  routes: state.llmRoutes,
                  onPatch,
                }),
              ),
              effortRow({
                t,
                label: t('minutesEffort'),
                hint: t('minutesEffortHint'),
                settingKey: 'minutesEffort',
                value: settings.minutesEffort || 'auto',
                onPatch,
              }),
            )
          : null,
        promptField(t, {
          label: t('minutesPromptLabel'),
          note: t('minutesPromptHint'),
          placeholder: t('minutesPromptPlaceholder'),
          value: settings.minutesPrompt,
          settingKey: 'minutesPrompt',
          onPatch,
          rows: 8,
        }),
      )
    }
    function SettingsAi({ t, settings, state, onPatch }) {
      const routes = state.llmRoutes && state.llmRoutes.length > 0
      return h(
        React.Fragment,
        null,
        toggleRow(t('aiCorrectLabel'), settings.aiCorrect === true, value => void onPatch({ aiCorrect: value }), {
          margin: `${space.sm}px 0 ${space.xs}px`,
        }),
        h('div', { style: { ...label2(), marginLeft: space.xl, marginBottom: space.md } }, t('aiCorrectHint')),
        routes
          ? h(
              React.Fragment,
              null,
              settingRow(
                t('aiCorrectModel'),
                modelSelect({
                  t,
                  value: settings.aiCorrectModel || 'auto',
                  settingKey: 'aiCorrectModel',
                  routes: state.llmRoutes,
                  onPatch,
                }),
              ),
              effortRow({
                t,
                label: t('aiCorrectEffort'),
                hint: t('aiCorrectEffortHint'),
                settingKey: 'aiCorrectEffort',
                value: settings.aiCorrectEffort || 'off',
                onPatch,
              }),
            )
          : null,
        promptField(t, {
          label: t('aiCorrectPromptLabel'),
          note: t('aiCorrectPromptHint'),
          placeholder: t('aiCorrectPromptPlaceholder'),
          value: settings.aiCorrectPrompt,
          settingKey: 'aiCorrectPrompt',
          onPatch,
          rows: 8,
        }),
      )
    }
    function SettingsTranslate({ t, settings, state, targets, onToggleTarget, onPatch }) {
      return h(
        React.Fragment,
        null,
        section(t('translateTargets')),
        toggleRow(
          t('translateEnabled'),
          targets.length > 0,
          value => {
            void onPatch({ translateTo: value ? nextTranslationTargets(settings, state) : [] })
          },
          { margin: `${space.sm}px 0` },
        ),
        h('div', { style: { ...label2(), marginBottom: space.sm } }, t('translateToggleHint')),
        h(
          'div',
          { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: space.sm } },
          ...LANGS.map(lang => {
            const on = targets.includes(lang.code)
            return h(
              'button',
              {
                key: lang.code,
                type: 'button',
                'aria-pressed': on ? 'true' : 'false',
                onClick: () => onToggleTarget(lang.code),
                className: 'dshm-btn',
                style: {
                  ...chip(on ? 'accent' : 'idle'),
                  cursor: 'pointer',
                  font: 'inherit',
                  height: 24,
                  padding: '0 10px',
                },
              },
              lang.name,
            )
          }),
        ),
        state.llmRoutes && state.llmRoutes.length > 0
          ? h(
              React.Fragment,
              null,
              section(t('tabTranslate')),
              settingRow(
                t('translateModel'),
                modelSelect({
                  t,
                  value: settings.translateModel || 'auto',
                  settingKey: 'translateModel',
                  routes: state.llmRoutes,
                  onPatch,
                }),
              ),
              effortRow({
                t,
                label: t('translateEffort'),
                hint: t('translateEffortHint'),
                settingKey: 'translateEffort',
                value: settings.translateEffort || 'off',
                onPatch,
              }),
              contextRow({
                t,
                label: t('translateContext'),
                hint: t('translateContextHint'),
                settingKey: 'translateContext',
                value: settings.translateContext ?? 2,
                onPatch,
              }),
              // A language added here is not backfilled: the lines spoken
              // before it existed are left to the retranslation button.
              section(t('retranslate')),
              h('div', { style: { ...label2(), marginBottom: space.sm } }, t('retranslateHint')),
              settingRow(
                t('retranslateModel'),
                modelSelect({
                  t,
                  value: settings.retranslateModel || 'auto',
                  settingKey: 'retranslateModel',
                  routes: state.llmRoutes,
                  onPatch,
                }),
              ),
              effortRow({
                t,
                label: t('retranslateEffort'),
                hint: t('retranslateEffortHint'),
                settingKey: 'retranslateEffort',
                value: settings.retranslateEffort || 'auto',
                onPatch,
              }),
              settingRow(
                t('retranslateBudget'),
                numberInput(
                  settings.retranslateBudget ?? 8000,
                  500,
                  500,
                  32000,
                  value => void onPatch({ retranslateBudget: value }),
                ),
                { hint: t('retranslateBudgetHint') },
              ),
            )
          : null,
      )
    }
    function SettingsOverlay({ t, settings, onPatch }) {
      return h(
        React.Fragment,
        null,
        toggleRow(
          t('overlayEnabledLabel'),
          settings.overlayEnabled !== false,
          value => void onPatch({ overlayEnabled: value }),
        ),
        h('div', { style: { ...label2(), marginLeft: space.xl, marginBottom: space.md } }, t('overlayEnabledHint')),
        settingRow(
          t('overlayScaleLabel'),
          numberInput(settings.overlayScale ?? 1, 0.1, 0.6, 1.5, value => void onPatch({ overlayScale: value })),
        ),
        settingRow(
          t('overlayLinesLabel'),
          numberInput(settings.overlayLines ?? 3, 1, 2, 5, value => void onPatch({ overlayLines: value })),
        ),
        toggleRow(t('overlayDragLabel'), settings.overlayDrag === true, value => void onPatch({ overlayDrag: value })),
        h('div', { style: { ...label2(), marginLeft: space.xl } }, t('overlayHint')),
      )
    }
    function SettingsSources({ t, settings, state, onPatch }) {
      const systemAudioSupported = !state.support || state.support.systemAudio !== false
      const remoteAudio = state.remoteAudio || null
      const remoteStatus = remoteAudio && remoteAudio.status
      let remoteStatusLine = null
      if (
        remoteStatus &&
        remoteStatus !== 'off' &&
        (settings.remoteMeeting === true || remoteStatus === 'unavailable')
      ) {
        let text
        if (remoteStatus === 'ready') text = t('remoteAudioReady')
        else if (remoteStatus === 'starting') text = t('remoteAudioStarting')
        else if (
          remoteStatus === 'unavailable' &&
          state.support &&
          state.support.platform === 'darwin' &&
          state.support.systemAudio === false
        ) {
          text = t('remoteAudioUnavailable')
        } else if (remoteStatus === 'unavailable') {
          text = t('remoteAudioMissing')
        } else {
          text = t('remoteAudioFailed', { reason: remoteAudio.reason || 'unknown' })
        }
        const color = remoteStatus === 'ready' ? T.success : remoteStatus === 'starting' ? T.warn : T.error
        remoteStatusLine = h('div', { style: { ...label2(), marginLeft: space.xl, marginTop: space.xs, color } }, text)
      }
      const retryRemoteAudio = () => {
        void engineRequest('/system-audio/retry', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        }).catch(() => {})
      }
      return h(
        React.Fragment,
        null,
        section(t('sourceGroup')),
        toggleRow(t('micSourceLabel'), settings.micEnabled !== false, value => {
          if (!value && settings.remoteMeeting !== true) return
          void onPatch({ micEnabled: value })
        }),
        h('div', { style: { ...label2(), marginLeft: space.xl } }, t('micSourceHint')),
        toggleRow(t('remoteMeetingLabel'), settings.remoteMeeting === true, value => {
          if (!value && settings.micEnabled === false) return
          void onPatch({ remoteMeeting: value })
        }),
        h('div', { style: { ...label2(), marginLeft: space.xl } }, t('remoteMeetingHint')),
        remoteStatusLine,
        remoteStatus &&
          (remoteStatus === 'failed' || remoteStatus === 'unavailable') &&
          systemAudioSupported &&
          settings.remoteMeeting === true
          ? h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                onClick: retryRemoteAudio,
                style: { ...btnSecondary(), marginLeft: space.xl, marginTop: space.sm },
              },
              t('remoteAudioRetry'),
            )
          : null,
        h('div', { style: { ...label2(), marginLeft: space.xl, marginTop: space.xs } }, t('sourceAtLeastOne')),
      )
    }
    function SettingsAudio({ t, settings, state, onPatch }) {
      const [devices, setDevices] = React.useState([])
      React.useEffect(() => {
        const media = navigator.mediaDevices
        if (!media || !media.enumerateDevices) return undefined
        let live = true
        const refresh = () => {
          media
            .enumerateDevices()
            .then(list => {
              if (live) setDevices(list.filter(item => item.kind === 'audioinput'))
            })
            .catch(() => {})
        }
        refresh()
        if (media.addEventListener) media.addEventListener('devicechange', refresh)
        return () => {
          live = false
          if (media.removeEventListener) media.removeEventListener('devicechange', refresh)
        }
      }, [])
      const deviceName = (item, index) => item.label || t('micDeviceFallback', { n: index + 1 })
      return h(
        React.Fragment,
        null,
        // Sources live on the general page; this page keeps the device and its processing.
        h('div', { style: hint() }, t('sourcesInGeneral')),
        section(t('audioMic')),
        settingRow(
          t('micDeviceLabel'),
          h(
            'select',
            {
              value: settings.micDeviceId || '',
              'aria-label': t('micDeviceLabel'),
              onChange: event => void onPatch({ micDeviceId: event.target.value }),
              style: { ...field(), maxWidth: 260 },
            },
            h('option', { value: '', style: optionStyle }, t('micDeviceDefault')),
            (devices ?? []).map((item, index) =>
              h(
                'option',
                { key: item.deviceId || String(index), value: item.deviceId, style: optionStyle },
                deviceName(item, index),
              ),
            ),
          ),
          { hint: t('micDeviceHint') },
        ),
        settingRow(
          t('micProcessingLabel'),
          h(
            'select',
            {
              value: settings.micProcessing || 'clean',
              'aria-label': t('micProcessingLabel'),
              onChange: event => void onPatch({ micProcessing: event.target.value }),
              style: { ...field(), maxWidth: 260 },
            },
            h('option', { value: 'clean', style: optionStyle }, t('micProcessingClean')),
            h('option', { value: 'raw', style: optionStyle }, t('micProcessingRaw')),
            h('option', { value: 'call', style: optionStyle }, t('micProcessingCall')),
          ),
          { hint: t('micProcessingHint') },
        ),
      )
    }
    function SettingsSpeakers({
      t,
      settings,
      onPatch,
      nameBook,
      onRemoveName,
      speakerIds,
      speakerNumbers,
      lookupSpeakerName,
      speakerCountText,
      onMergeSpeaker,
      onRememberVoice,
      voiceprintProfiles,
    }) {
      const [voiceprintNotice, setVoiceprintNotice] = React.useState(null)
      const voiceprintTimer = React.useRef(null)
      React.useEffect(
        () => () => {
          if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
        },
        [],
      )
      const rememberVoice = async speaker => {
        const name = lookupSpeakerName(speaker)
        if (!name || !onRememberVoice) return
        if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
        const ok = await onRememberVoice(speaker, name)
        setVoiceprintNotice({
          text: t(ok ? 'voiceprintRemembered' : 'voiceprintRememberFailed', { name }),
          tone: ok ? T.success : T.warn,
        })
        voiceprintTimer.current = setTimeout(() => setVoiceprintNotice(null), 4000)
      }
      return h(
        React.Fragment,
        null,
        toggleRow(
          t('voiceprintMatchingLabel'),
          settings.voiceprintMatching === true,
          value => void onPatch({ voiceprintMatching: value }),
        ),
        h(
          'div',
          { style: { ...label2(), marginLeft: space.xl, lineHeight: 1.55, marginBottom: space.md } },
          t('voiceprintMatchingHint'),
        ),
        voiceprintNotice
          ? h(
              'div',
              {
                role: 'status',
                'aria-live': 'polite',
                style: { fontSize: type.sm, color: voiceprintNotice.tone, marginBottom: space.sm },
              },
              voiceprintNotice.text,
            )
          : null,
        section(t('speakerHint')),
        settingRow(
          t('micExpectedSpeakers'),
          numberInput(
            settings.micExpectedSpeakers ?? 0,
            1,
            0,
            20,
            value => void onPatch({ micExpectedSpeakers: value }),
          ),
        ),
        settingRow(
          t('remoteExpectedSpeakers'),
          numberInput(
            settings.remoteExpectedSpeakers ?? 0,
            1,
            0,
            20,
            value => void onPatch({ remoteExpectedSpeakers: value }),
          ),
          { hint: t('speakerTrackHint') },
        ),
        section(t('tabSpeakers')),
        speakerIds.length === 0
          ? h('span', { style: label2() }, t('speakerEmpty'))
          : speakerIds.map(speaker =>
              h(
                'div',
                {
                  key: domKey('sp', speaker),
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: space.sm,
                    padding: `${space.xs}px 0`,
                    fontSize: type.sm,
                    borderBottom: `1px solid ${T.border1}`,
                  },
                },
                h(
                  'span',
                  { style: { minWidth: 120, color: T.label } },
                  speakerRefLabel(t, speaker, lookupSpeakerName(speaker), speakerNumbers),
                ),
                h('span', { style: { ...label2(), ...mono } }, speakerCountText(speaker)),
                h('span', { style: { flex: 1 } }),
                lookupSpeakerName(speaker) &&
                  hasVoiceprintFor(voiceprintProfiles, lookupSpeakerName(speaker), parseSpeakerRef(speaker).source)
                  ? h(
                      'span',
                      { title: t('voiceprintSavedHint'), style: { ...label2(), color: T.success } },
                      t('voiceprintSaved'),
                    )
                  : null,
                lookupSpeakerName(speaker)
                  ? actionButton(t('rememberVoiceprint'), () => void rememberVoice(speaker), {
                      key: domKey('rememberVoice', speaker),
                      size: 'small',
                      title: t('rememberVoiceprintHint'),
                    })
                  : null,
                speakerIds.filter(other => parseSpeakerRef(other).source === parseSpeakerRef(speaker).source).length > 1
                  ? h(
                      'select',
                      {
                        value: '',
                        'aria-label': t('speakerMerge', {
                          name: speakerRefLabel(t, speaker, lookupSpeakerName(speaker), speakerNumbers),
                        }),
                        onChange: event => {
                          if (event.target.value) void onMergeSpeaker(speaker, event.target.value)
                        },
                        style: { ...field(), height: 24, fontSize: type.xs, maxWidth: 160 },
                      },
                      h(
                        'option',
                        { value: '', style: optionStyle },
                        t('speakerMerge', {
                          name: speakerRefLabel(t, speaker, lookupSpeakerName(speaker), speakerNumbers),
                        }),
                      ),
                      speakerIds
                        .filter(
                          other =>
                            other !== speaker && parseSpeakerRef(other).source === parseSpeakerRef(speaker).source,
                        )
                        .map(other =>
                          h(
                            'option',
                            { key: other, value: other, style: optionStyle },
                            speakerRefLabel(t, other, lookupSpeakerName(other), speakerNumbers),
                          ),
                        ),
                    )
                  : null,
              ),
            ),
        section(t('nameBook')),
        h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
          nameBook.length === 0
            ? h('span', { style: label2() }, t('nameBookEmpty'))
            : nameBook.map(name =>
                h(
                  'span',
                  { key: name, style: { ...chipRemovable(), maxWidth: '100%' } },
                  h('span', { style: chipName() }, name),
                  h(
                    'button',
                    {
                      type: 'button',
                      title: t('removeName'),
                      'aria-label': `${t('removeName')} ${name}`,
                      onClick: () => void onRemoveName(name),
                      style: {
                        border: 'none',
                        background: 'transparent',
                        color: 'inherit',
                        cursor: 'pointer',
                        fontSize: 13,
                        lineHeight: 1,
                        padding: 0,
                        opacity: 0.7,
                      },
                    },
                    '×',
                  ),
                ),
              ),
        ),
      )
    }
    const writeClipboard = async text => {
      if (!text || !navigator.clipboard) return false
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        return false
      }
    }
    function useNoticeBoard() {
      const [events, setEvents] = React.useState([])
      const push = React.useCallback(notice => {
        setEvents(previous => {
          const next = previous.filter(item => item.key !== notice.key)
          next.push(notice)
          return next.slice(-20)
        })
      }, [])
      const clear = React.useCallback(key => setEvents(previous => previous.filter(item => item.key !== key)), [])
      return React.useMemo(() => ({ events, push, clear }), [events, push, clear])
    }
    function useSettings(t, notices) {
      const [settings, setSettings] = React.useState(initialClientSettings)
      React.useEffect(() => {
        void getJson('/settings').then(value => {
          if (value) setSettings(value)
        })
      }, [])
      const settingsRef = React.useRef(settings)
      settingsRef.current = settings
      const targets = Array.isArray(settings.translateTo)
        ? settings.translateTo
        : settings.translateTo && settings.translateTo !== 'off'
          ? [settings.translateTo]
          : []
      const patchSettings = async patch => {
        const previous = { ...settingsRef.current }
        setSettings(current => ({ ...current, ...patch }))
        try {
          const response = await engineRequest('/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch),
          })
          if (!response.ok) {
            let detail = `HTTP ${response.status}`
            try {
              detail = (await response.json()).error || detail
            } catch {}
            throw Object.assign(new Error(reasonText(t, detail)), { detail })
          }
          setSettings(await response.json())
          engineRefreshSoon()
          return true
        } catch (error) {
          const rollback = {}
          for (const key of Object.keys(patch)) rollback[key] = previous[key]
          setSettings(current => ({ ...current, ...rollback }))
          notices.push(
            eventNotice(
              'settingsNotice',
              t('settingsSaveFailed', { reason: error.message || String(error) }),
              'error',
              {
                title: String(error.detail ?? error.message ?? error),
              },
            ),
          )
          return false
        }
      }
      const toggleTarget = lang => {
        const next = targets.includes(lang) ? targets.filter(item => item !== lang) : [...targets, lang]
        void patchSettings({ translateTo: next })
      }
      return { settings, targets, patchSettings, toggleTarget }
    }
    function useMeetingBook(t, tab, setTab, notices) {
      const [history, setHistory] = React.useState(null)
      const [viewing, setViewing] = React.useState(null)
      const [selected, setSelected] = React.useState({})
      const [confirming, setConfirming] = React.useState(false)
      const loadHistory = React.useCallback(async () => {
        const value = await getJson('/meetings')
        setHistory(value ? (value.meetings ?? []) : [])
      }, [])
      const loadMeeting = React.useCallback(
        async (id, options = {}) => {
          // Same-meeting refreshes keep the current content on screen. Only opening
          // another meeting (or an explicit reopen) shows the loading placeholder.
          setViewing(current => {
            if (!options.open && current && current.id === id && !current.loading) return current
            return { id, loading: true, captions: [], minutes: '', audit: null, info: {}, title: null, tracks: [] }
          })
          try {
            const response = await engineRequest(`/meetings/${encodeURIComponent(id)}`, {
              cache: 'no-store',
            })
            if (!response.ok) {
              if (options.open === true) setTab('transcript')
              return null
            }
            const value = await response.json()
            const summary = (value.meeting && typeof value.meeting === 'object' ? value.meeting : {}) || {}
            const next = {
              id,
              captions: value.captions ?? [],
              minutes: value.minutes ?? '',
              audit: value.audit ?? null,
              info: summary.info ?? {},
              title: summary.title ?? null,
              startedAt: summary.startedAt ?? null,
              durationSeconds: summary.durationSeconds ?? null,
              tracks: Array.isArray(summary.tracks) ? summary.tracks : [],
              // A re-cut knows the original it came from; an original knows the
              // re-cut inside its directory, if one exists.
              recutOf: summary.recutOf || null,
              recutId: summary.recutId || null,
              // The dialogue reading and the meeting's own notes/questions.
              turns: Array.isArray(value.turns) ? value.turns : [],
              notes: typeof value.notes === 'string' ? value.notes : '',
              qa: Array.isArray(value.qa) ? value.qa : [],
            }
            setViewing(next)
            if (options.open === true) setTab('transcript')
            return next.minutes
          } catch {
            return null
          }
        },
        [setTab],
      )
      const saveInfo = async (id, patch) => {
        const before = history
        const beforeViewing = viewing
        const apply = (list, info2) =>
          (list ?? []).map(item =>
            item.id === id
              ? {
                  ...item,
                  info: { ...(item.info ?? {}), ...info2 },
                  // The engine prefers the user's title over the minutes heading.
                  title: info2.title || item.title || null,
                }
              : item,
          )
        setHistory(list => apply(list, patch))
        setViewing(current =>
          current && current.id === id
            ? {
                ...current,
                info: { ...(current.info ?? {}), ...patch },
                title: patch.title || current.title || null,
              }
            : current,
        )
        const result = await patchMeetingInfo({ id, ...patch })
        if (!result.ok) {
          setHistory(before)
          setViewing(beforeViewing)
          notices.push(
            eventNotice(
              'infoNotice',
              t('saveFailed', { reason: statusReason(t, result.data && result.data.error, result.status) }),
              'error',
              { meetingId: id },
            ),
          )
          return false
        }
        const info = (result.data && result.data.info) || patch
        setHistory(list => apply(list, info))
        setViewing(current =>
          current && current.id === id ? { ...current, info: { ...(current.info ?? {}), ...info } } : current,
        )
        notices.push(eventNotice('infoNotice', t('saved'), 'success', { meetingId: id }))
        return true
      }
      const exportOne = async (item, format) => {
        const result = await exportMeeting(item.id, format)
        if (!result.ok) {
          notices.push(
            eventNotice('exportNotice', t('exportFailed', { reason: reasonText(t, result.error) }), 'error', {
              meetingId: item.id,
            }),
          )
          return false
        }
        return true
      }
      const syncMinutes = async () => {
        const ids = Object.keys(selected).filter(id => selected[id])
        const result = await postJson('/minutes/export', ids.length > 0 ? { ids } : {})
        if (!result.ok) return { ok: false, error: reasonText(t, result.data && result.data.error) }
        const data = result.data || {}
        return { ok: true, count: (data.exported && data.exported.length) || 0, dir: data.dir || '' }
      }
      const deleteSelected = async () => {
        const ids = Object.keys(selected).filter(id => selected[id])
        if (ids.length === 0) return
        const result = await postJson('/meetings/delete', { ids })
        if (!result.ok) {
          const reason = reasonText(t, result.data && result.data.error)
          notices.push(eventNotice('deleteNotice', t('deleteFailed', { reason }), 'error'))
          setConfirming(false)
          return
        }
        setSelected({})
        setConfirming(false)
        const deleted = new Set(result.data.deleted || ids)
        if (viewing && (deleted.has(viewing.id) || (viewing.recutOf && deleted.has(viewing.recutOf)))) setViewing(null)
        void loadHistory()
      }
      const toggleAll = () => {
        const ids = (history || []).map(item => item.id)
        const picked = ids.filter(id => selected[id])
        if (picked.length === ids.length) {
          setSelected({})
          return
        }
        const next = {}
        for (const id of ids) next[id] = true
        setSelected(next)
      }
      const openMeeting = React.useCallback(id => void loadMeeting(id, { open: true }), [loadMeeting])
      React.useEffect(() => {
        void loadHistory()
      }, [loadHistory])
      React.useEffect(() => {
        if (tab === 'library') void loadHistory()
      }, [tab, loadHistory])
      return {
        history,
        viewing,
        setViewing,
        selected,
        setSelected,
        confirming,
        setConfirming,
        loadHistory,
        loadMeeting,
        openMeeting,
        toggleAll,
        deleteSelected,
        syncMinutes,
        saveInfo,
        exportOne,
      }
    }
    function useLibrary(history) {
      const emptyFilter = { q: '', project: '', tag: '', from: '', to: '' }
      const [filter, setFilter] = React.useState(emptyFilter)
      const [debouncedQ, setDebouncedQ] = React.useState('')
      const [results, setResults] = React.useState(null)
      const [searching, setSearching] = React.useState(false)
      const [searchFailed, setSearchFailed] = React.useState(false)
      const requestSeq = React.useRef(0)
      const q = String(filter.q ?? '').trim()
      React.useEffect(() => {
        const id = setTimeout(() => setDebouncedQ(q), 250)
        return () => clearTimeout(id)
      }, [q])
      const active = hasLibraryFilter({ ...filter, q: debouncedQ })
      React.useEffect(() => {
        if (!active) {
          setResults(null)
          setSearchFailed(false)
          return undefined
        }
        const seq = ++requestSeq.current
        setSearching(true)
        setSearchFailed(false)
        void searchMeetings({ ...filter, q: debouncedQ }).then(value => {
          if (requestSeq.current !== seq) return
          setSearching(false)
          if (value) setResults(value.meetings ?? [])
          else {
            setResults(null)
            setSearchFailed(true)
          }
        })
      }, [active, debouncedQ, filter.project, filter.tag, filter.from, filter.to])
      const rows = active ? (results ?? []) : (history ?? [])
      const snippets = new Map((active ? (results ?? []) : []).map(item => [item.id, item.snippet]))
      const facets = React.useMemo(() => facetsOf(history ?? []), [history])
      return {
        filter,
        setFilter,
        searching: active && (searching || (results === null && !searchFailed)),
        searchFailed: active && searchFailed,
        active,
        rows,
        snippets,
        facets,
        query: debouncedQ.toLowerCase(),
      }
    }
    function useInfoEditor(book, notices) {
      const [editingId, setEditingId] = React.useState(null)
      const [draft, setDraft] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const item = editingId == null ? null : ((book.history ?? []).find(meeting => meeting.id === editingId) ?? null)
      const open = meeting => {
        if (!meeting) return
        const info = meeting.info ?? {}
        setEditingId(meeting.id)
        setDraft({
          title: info.title ?? '',
          project: info.project ?? '',
          tags: Array.isArray(info.tags) ? [...info.tags] : [],
          tagDraft: '',
          notes: info.notes ?? '',
        })
      }
      const close = React.useCallback(() => {
        setEditingId(null)
        setDraft(null)
      }, [])
      const update = React.useCallback(patch => setDraft(current => (current ? { ...current, ...patch } : current)), [])
      const addTag = React.useCallback(() => {
        setDraft(current => {
          if (!current) return current
          const tags = parseTags([...current.tags, current.tagDraft])
          return { ...current, tags, tagDraft: '' }
        })
      }, [])
      const removeTag = React.useCallback(index => {
        setDraft(current => (current ? { ...current, tags: current.tags.filter((_, at) => at !== index) } : current))
      }, [])
      const save = React.useCallback(async () => {
        if (!draft || !item || saving) return
        setSaving(true)
        try {
          const patch = {
            title: draft.title.trim(),
            project: draft.project.trim(),
            tags: parseTags([...draft.tags, draft.tagDraft]),
            notes: draft.notes,
          }
          if (await book.saveInfo(item.id, patch)) close()
        } finally {
          setSaving(false)
        }
      }, [draft, item, saving, book.saveInfo, close])
      return { item, draft, saving, open, close, update, addTag, removeTag, save }
    }
    function useRecognitionTest() {
      const [state, setState] = React.useState({ result: null, testing: false })
      const run = async (baseUrl, model) => {
        setState(current => ({ ...current, testing: true }))
        const response = await testRecognition({ baseUrl, model })
        const data = response.ok && response.data && typeof response.data === 'object' ? response.data : {}
        const ok = response.ok && data.ok !== false
        setState({
          testing: false,
          result: ok
            ? {
                ok: true,
                models: Array.isArray(data.models) ? data.models : [],
                picked: typeof data.picked === 'string' ? data.picked : null,
                ms: Number(data.ms) || 0,
              }
            : { ok: false, error: data.error || `HTTP ${response.status}` },
        })
      }
      return { ...state, run }
    }
    /** Discover the configured service's models without changing the test-connection card. */
    function useRecognitionCatalog(baseUrl) {
      const url = typeof baseUrl === 'string' ? baseUrl.trim() : ''
      const [catalog, setCatalog] = React.useState({ url: '', loading: false, models: [], error: null })
      React.useEffect(() => {
        if (!/^https?:\/\//i.test(url)) {
          setCatalog({ url, loading: false, models: [], error: null })
          return undefined
        }
        let live = true
        setCatalog({ url, loading: true, models: [], error: null })
        void testRecognition({ baseUrl: url, model: '' })
          .then(response => {
            if (!live) return
            const data = response.ok && response.data && typeof response.data === 'object' ? response.data : {}
            const ok = response.ok && data.ok !== false
            setCatalog({
              url,
              loading: false,
              models: ok && Array.isArray(data.models) ? data.models : [],
              error: ok ? null : data.error || `HTTP ${response.status}`,
            })
          })
          .catch(error => {
            if (live) setCatalog({ url, loading: false, models: [], error: String(error?.message || error) })
          })
        return () => {
          live = false
        }
      }, [url])
      return catalog
    }
    function useClock(active) {
      const [now, setNow] = React.useState(() => Date.now())
      React.useEffect(() => {
        if (!active) return undefined
        setNow(Date.now())
        const id = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(id)
      }, [active])
      return now
    }
    // Long meetings are generated and verified in parts; do not report a timeout
    // while those bounded calls are still making progress.
    const MINUTES_TIMEOUT_MS = 60 * 60 * 1000
    function useMinutes(t, tab, state, viewing, loadMeeting, notices) {
      const [minutes, setMinutes] = React.useState(null)
      const [audit, setAudit] = React.useState(null)
      const pushNotice = notices.push
      const clearNotice = notices.clear
      const [pending, setPending] = React.useState(null)
      const requestLock = React.useRef(false)
      const pendingAt = pending ? pending.at : null
      const loadMinutes = React.useCallback(async () => {
        const value = await getJson('/minutes')
        const text = (value && value.minutes) || ''
        setMinutes(text)
        setAudit((value && value.audit) || null)
        return text
      }, [])
      const refreshMinutes = React.useCallback(() => {
        if (viewing) void loadMeeting(viewing.id)
        else void loadMinutes()
      }, [viewing, loadMeeting, loadMinutes])
      const requestMinutes = React.useCallback(async () => {
        if (requestLock.current) return
        const before = viewing ? viewing.minutes : minutes
        const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
        const at = Date.now()
        requestLock.current = true
        clearNotice('minutesHint')
        setPending({ at, before, seen: false })
        try {
          const response = await engineRequest('/minutes/generate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(viewing ? { id: viewing.id } : {}),
          })
          if (response.status === 409) {
            setPending({ at, before, seen: true })
            return
          }
          if (!response.ok) {
            let detail = ''
            try {
              detail = (await response.json()).error || ''
            } catch {}
            setPending(null)
            pushNotice(eventNotice('minutesHint', statusReason(t, detail, response.status), 'error', { meetingId }))
            return
          }
        } catch (error) {
          setPending(null)
          pushNotice(eventNotice('minutesHint', String((error && error.message) || error), 'error', { meetingId }))
        } finally {
          requestLock.current = false
        }
      }, [viewing, minutes, state.dir, pushNotice, clearNotice])
      const cancelMinutes = React.useCallback(async () => {
        try {
          const response = await engineRequest('/minutes/cancel', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          const body = await response.json().catch(() => ({}))
          if (response.status === 404) {
            pushNotice(
              eventNotice('minutesHint', t('minutesCancelNeedsRestart'), 'error', {
                meetingId: viewing ? viewing.id : meetingKeyOf(state.dir),
              }),
            )
            return
          }
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          if (body.cancelling !== true) {
            setPending(null)
            refreshMinutes()
          }
        } catch (error) {
          pushNotice(
            eventNotice('minutesHint', t('minutesCancelFailed'), 'error', {
              meetingId: viewing ? viewing.id : meetingKeyOf(state.dir),
            }),
          )
        }
      }, [t, viewing, state.dir, pushNotice, refreshMinutes, meetingKeyOf])
      const copyMinutes = () => {
        const source = viewing ? viewing.minutes : minutes
        void writeClipboard(String(source || ''))
      }
      React.useEffect(() => {
        if (!pending) return
        const error = state.minutesError
        if (error && (error.at ?? 0) >= pending.at) {
          pushNotice(
            eventNotice('minutesHint', t('minutesFailed'), 'error', {
              meetingId: viewing ? viewing.id : meetingKeyOf(state.dir),
            }),
          )
          setPending(null)
          return
        }
        if (state.minutesGenerating) {
          if (!pending.seen) setPending({ ...pending, seen: true })
          return
        }
        const source = viewing ? viewing.minutes : minutes
        if (pending.seen || (source !== null && source !== pending.before)) {
          setPending(null)
          clearNotice('minutesHint')
          refreshMinutes()
        }
      }, [
        state.minutesGenerating,
        state.minutesError,
        pending,
        minutes,
        viewing,
        state.dir,
        refreshMinutes,
        pushNotice,
        clearNotice,
      ])
      React.useEffect(() => {
        if (pendingAt === null) return undefined
        const id = setTimeout(() => {
          pushNotice(
            eventNotice('minutesHint', t('minutesTimeout'), 'error', {
              meetingId: viewing ? viewing.id : meetingKeyOf(state.dir),
            }),
          )
          setPending(null)
        }, MINUTES_TIMEOUT_MS)
        return () => clearTimeout(id)
      }, [pendingAt, viewing, state.dir, t, pushNotice])
      React.useEffect(() => {
        if (tab !== 'minutes' || !viewing) return undefined
        void loadMeeting(viewing.id)
        if (!state.minutesGenerating) return undefined
        const id = setInterval(() => {
          void loadMeeting(viewing.id)
        }, 2000)
        return () => clearInterval(id)
      }, [tab, viewing && viewing.id, state.minutesGenerating, loadMeeting])
      React.useEffect(() => {
        if (tab !== 'minutes' || viewing) return undefined
        void loadMinutes()
        const id = setInterval(() => {
          void loadMinutes()
        }, 3000)
        return () => clearInterval(id)
      }, [tab, loadMinutes, viewing])
      return {
        minutes,
        audit,
        loadMinutes,
        requestMinutes,
        cancelMinutes,
        refreshMinutes,
        copyMinutes,
        cancelling: state.minutesCancelling === true,
        progress: state.minutesProgress ?? null,
        busy: Boolean(pending) || state.minutesGenerating === true,
      }
    }
    function useSpeakers(t, viewing, loadMeeting, notices, state) {
      const [nameBook, setNameBook] = React.useState([])
      const [speakerMenu, setSpeakerMenu] = React.useState(null)
      const [renaming, setRenaming] = React.useState(null)
      const [confirmDiarizeDelete, setConfirmDiarizeDelete] = React.useState(false)
      const [voiceprintProfiles, setVoiceprintProfiles] = React.useState([])
      const pushNotice = notices.push
      const clearNotice = notices.clear
      const loadRegistry = React.useCallback(async () => {
        const value = await getJson('/speakers/registry')
        if (value) setNameBook(value.names ?? [])
      }, [])
      const loadVoiceprints = React.useCallback(async () => {
        const value = await getJson('/voiceprints')
        if (value) setVoiceprintProfiles(Array.isArray(value.profiles) ? value.profiles : [])
      }, [])
      React.useEffect(() => {
        void loadRegistry()
        void loadVoiceprints()
      }, [loadRegistry, loadVoiceprints])
      const removeName = async name => {
        const value = await postAction('/speakers/registry/remove', { name })
        if (value) {
          setNameBook(value.names ?? [])
          pushNotice(eventNotice('voiceprintNotice', t('voiceprintRemoved', { name }), 'info'))
          void loadVoiceprints()
        }
      }
      const rememberVoiceprint = async (speakerRef, name) => {
        const parsed = parseSpeakerRef(speakerRef)
        const result = await postJson('/voiceprints/learn', {
          ...(viewing ? { id: viewing.id } : {}),
          speaker: parsed.speaker,
          source: parsed.source,
          name,
        })
        if (result.ok) await loadVoiceprints()
        return result.ok
      }
      const renamingRef = React.useRef(null)
      React.useEffect(() => {
        renamingRef.current = renaming
      }, [renaming])
      const commitRename = React.useCallback(async () => {
        const target = renamingRef.current
        if (!target) return
        await postAction('/speakers/rename', {
          id: viewing ? viewing.id : undefined,
          speaker: target.speaker,
          source: target.source,
          name: target.value,
        })
        setRenaming(null)
        void loadRegistry()
        if (viewing) void loadMeeting(viewing.id, { open: true })
      }, [viewing, loadRegistry, loadMeeting])
      const renameInput = React.useCallback(value => setRenaming(previous => ({ ...previous, value })), [])
      const cancelRename = React.useCallback(() => setRenaming(null), [])
      const openSpeakerMenu = React.useCallback((caption, event) => {
        const current = event.currentTarget
        const rect = current.getBoundingClientRect()
        const root = typeof current.closest === 'function' ? current.closest(`.${PAGE_CLASS}`) : null
        const bounds = root && root.getBoundingClientRect ? root.getBoundingClientRect() : null
        const width = 250
        const height = 200
        const left = bounds ? bounds.left : 0
        const right = bounds ? bounds.right : window.innerWidth || 1200
        const top = bounds ? bounds.top : 0
        const bottom = bounds ? bounds.bottom : window.innerHeight || 800
        setSpeakerMenu({
          id: caption.id,
          key: speakerKeyOf(caption),
          source: sourceOfCaption(caption),
          x: Math.max(left + 8, Math.min(rect.left, right - width - 8)),
          y: Math.max(top + 8, Math.min(rect.bottom + 4, bottom - height - 8)),
        })
      }, [])
      const diarizeNow = async () => {
        setConfirmDiarizeDelete(false)
        setSpeakerMenu(null)
        clearNotice('speakerNotice')
        const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
        try {
          const response = await engineRequest('/diarize', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(viewing ? { id: viewing.id } : {}),
          })
          if (!response.ok) {
            let code = ''
            try {
              code = (await response.json()).error || ''
            } catch {}
            if (code === 'diarization-model-missing') {
              pushNotice(eventNotice('speakerNotice', t('diarizeNoModel'), 'warning', { meetingId }))
            } else if (code === 'meeting-recording' || code === 'stop the meeting first') {
              pushNotice(eventNotice('speakerNotice', t('reasonRecording'), 'warning', { meetingId }))
            } else {
              pushNotice(eventNotice('speakerNotice', t('diarizeFailed'), 'error', { meetingId }))
            }
          }
        } catch {
          pushNotice(eventNotice('speakerNotice', t('diarizeFailed'), 'error', { meetingId }))
        }
      }
      const matchVoiceprints = async () => {
        clearNotice('speakerNotice')
        const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
        const result = await postJson('/voiceprints/match', viewing ? { id: viewing.id } : {})
        if (!result.ok) {
          pushNotice(eventNotice('speakerNotice', t('voiceprintMatchFailed'), 'warning', { meetingId }))
          return
        }
        if ((result.data.profiles ?? 0) === 0) {
          pushNotice(eventNotice('speakerNotice', t('voiceprintNoProfiles'), 'info', { meetingId }))
          return
        }
        pushNotice(
          eventNotice(
            'speakerNotice',
            t('voiceprintMatchDone', { matched: result.data.matched ?? 0, total: result.data.total ?? 0 }),
            result.data.matched > 0 ? 'success' : 'info',
            { meetingId },
          ),
        )
        if (viewing) void loadMeeting(viewing.id, { open: true })
      }
      const deleteDiarization = async () => {
        setConfirmDiarizeDelete(false)
        setSpeakerMenu(null)
        await postAction('/diarize/delete', viewing ? { id: viewing.id } : {})
        if (viewing) void loadMeeting(viewing.id)
      }
      const assignSpeaker = async (captionId, speaker, source = null) => {
        setSpeakerMenu(null)
        await postAction('/speakers/assign', {
          ...(viewing ? { id: viewing.id } : {}),
          captionId,
          speaker,
          source,
        })
        if (viewing) void loadMeeting(viewing.id)
      }
      const mergeSpeaker = async (from, to, sourceHint = null) => {
        setSpeakerMenu(null)
        const left = typeof from === 'string' ? parseSpeakerRef(from) : { source: sourceHint, speaker: Number(from) }
        const right = typeof to === 'string' ? parseSpeakerRef(to) : { source: left.source, speaker: Number(to) }
        if (left.source !== right.source) return
        await postAction('/speakers/merge', {
          ...(viewing ? { id: viewing.id } : {}),
          from: left.speaker,
          to: right.speaker,
          source: left.source,
        })
        if (viewing) void loadMeeting(viewing.id)
      }
      const startRename = (captionId, key, value) => {
        setSpeakerMenu(null)
        const { source, speaker } = parseSpeakerRef(key)
        setRenaming({ id: captionId, speaker, source, value })
      }
      return {
        nameBook,
        speakerMenu,
        setSpeakerMenu,
        renaming,
        setRenaming,
        confirmDiarizeDelete,
        setConfirmDiarizeDelete,
        removeName,
        commitRename,
        renameInput,
        cancelRename,
        openSpeakerMenu,
        rememberVoiceprint,
        voiceprintCount: voiceprintProfiles.length,
        voiceprintProfiles,
        matchVoiceprints,
        diarizeNow,
        deleteDiarization,
        assignSpeaker,
        mergeSpeaker,
        startRename,
      }
    }
    const REFINE_TIMEOUT_MS = 60 * 60 * 1000
    function useJobs(t, viewing, loadMeeting, loadHistory, targets, state, notices) {
      const [refinePending, setRefinePending] = React.useState(null)
      const [recutPending, setRecutPending] = React.useState(false)
      const recutInFlight = React.useRef(false)
      const recutting = state.recutting === true || recutPending
      const refinePendingAt = refinePending ? refinePending.at : null
      const refinePendingId = refinePending ? refinePending.id : null
      const pushNotice = notices.push
      const clearNotice = notices.clear
      const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
      const refineErrorText = code =>
        ({
          'already-refining': t('refineAlready'),
          'already-diarizing': t('reasonDiarizing'),
          'already-recutting': t('reasonRecutting'),
          'meeting-recording': t('refineRecording'),
          'whisper-missing': t('refineNoModel'),
          'no-meeting': t('refineNoCaptions'),
          'no-audio': t('refineNoAudio'),
          'no-such-meeting': t('refineNoMeeting'),
        })[code] ?? reasonText(t, code, 'refineFailed')
      const refineNow = async () => {
        clearNotice('refineNotice')
        const target = viewing ? viewing.id : null
        const result = await postJson('/refine', target ? { id: target } : {})
        if (!result.ok) {
          pushNotice(
            eventNotice('refineNotice', t('refineNote', { reason: refineErrorText(result.data.error) }), 'error', {
              meetingId: target,
            }),
          )
          return
        }
        setRefinePending({ id: target, revAt: state.refineRev ?? 0, at: Date.now() })
      }
      React.useEffect(() => {
        if (!refinePending) return
        if ((state.refineRev ?? 0) <= refinePending.revAt) return
        const target = refinePending.id
        const skipped = state.skipped
        const failed = skipped && skipped.code === 'failed' && (!target || meetingKeyOf(skipped.dir) === target)
        setRefinePending(null)
        if (failed) return
        pushNotice(
          eventNotice('refineNotice', target ? t('refineDone', { id: target }) : t('refineDoneCurrent'), 'success', {
            meetingId: target,
          }),
        )
        if (target) void loadMeeting(target)
        void loadHistory()
      }, [state.refineRev, state.refining, state.skipped, refinePending, loadMeeting, loadHistory, t, pushNotice])
      React.useEffect(() => {
        if (refinePendingAt === null) return undefined
        const id = setTimeout(() => {
          setRefinePending(null)
          pushNotice(eventNotice('refineNotice', t('refineFailed'), 'error', { meetingId: refinePendingId }))
        }, REFINE_TIMEOUT_MS)
        return () => clearTimeout(id)
      }, [refinePendingAt, refinePendingId, t, pushNotice])
      const retryTranslations = () => {
        void engineRequest('/translate/retry', { method: 'POST' })
          .then(() => engineRefreshSoon())
          .catch(() => {})
      }
      const retranslateErrorText = code =>
        ({
          'meeting-recording': t('retranslateRecording'),
          'nothing-to-translate': t('retranslateNothing'),
          'no-targets': t('retranslateNoTargets'),
          'already-running': t('retranslateAlready'),
        })[code] ?? reasonText(t, code, 'retranslateNothing')
      const startRetranslate = async () => {
        clearNotice('retranslateNote')
        const body = viewing ? { id: viewing.id, langs: targets } : { langs: targets }
        const result = await postJson('/translate/retranslate/start', body)
        if (!result.ok) {
          pushNotice(
            eventNotice(
              'retranslateNote',
              t('retranslateNote', { reason: retranslateErrorText(result.data.error) }),
              'warning',
              { meetingId },
            ),
          )
          return
        }
        engineRefreshSoon()
      }
      const cancelRetranslate = () => {
        const jobId = state.retranslate?.jobId
        void engineRequest('/translate/retranslate/cancel', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(jobId ? { jobId } : {}),
        })
          .then(() => engineRefreshSoon())
          .catch(() => {})
      }
      const recutNow = async () => {
        if (recutInFlight.current) return
        recutInFlight.current = true
        setRecutPending(true)
        clearNotice('recutNote')
        try {
          const result = await postJson('/recut', viewing ? { id: viewing.id } : {})
          if (!result.ok) {
            if (result.data && result.data.error === 'already-recutting') {
              pushNotice(eventNotice('recutNote', t('reasonRecutting'), 'info', { meetingId }))
              engineRefreshSoon()
              return
            }
            pushNotice(eventNotice('recutNote', t('recutFailed'), 'error', { meetingId }))
            return
          }
          const payload = result.data
          if (payload.available === false) {
            const why = { restart: 'recutNeedsRestart', 'no-engine': 'recutNoEngine' }
            pushNotice(
              eventNotice(
                'recutNote',
                why[payload.reason] ? t(why[payload.reason]) : reasonText(t, payload.reason, 'recutNoModel'),
                'warning',
                { meetingId },
              ),
            )
            return
          }
          if (!payload.id) {
            pushNotice(eventNotice('recutNote', t('recutFailed'), 'error', { meetingId }))
            return
          }
          pushNotice(eventNotice('recutNote', t('recutDone', { id: payload.id }), 'success'))
          const ai = payload.aiCorrections
          if (ai && Number(ai.missed) > 0) {
            pushNotice(eventNotice('recutAiMissed', t('recutAiMissed', { n: ai.missed }), 'info', { ttl: 2e4 }))
          }
          void loadHistory()
          void loadMeeting(payload.id)
        } finally {
          setRecutPending(false)
          recutInFlight.current = false
        }
      }
      return { retryTranslations, refineNow, startRetranslate, cancelRetranslate, recutNow, recutting }
    }
    function useTranscriptView(t, tab, state, viewing, captions, setTab, notices) {
      const [search, setSearch] = React.useState('')
      const [matchIndex, setMatchIndex] = React.useState(0)
      const [highlight, setHighlight] = React.useState(null)
      const [showRefined, setShowRefined] = React.useState(false)
      const [openRefined, setOpenRefined] = React.useState({})
      const id = viewing ? viewing.id : meetingKeyOf(state.dir)
      const [playback, setPlayback] = React.useState({ active: false, playingId: null, rate: 1 })
      const [previewTime, setPreviewTime] = React.useState(null)
      const [playbackAway, setPlaybackAway] = React.useState(false)
      const [seekTick, setSeekTick] = React.useState(0)
      const transport = React.useRef(null)
      const captionsRef = React.useRef(captions)
      captionsRef.current = captions
      if (!transport.current) {
        transport.current = createPlayback(
          engineRequest,
          setPlayback,
          detail => {
            notices.push(eventNotice('playbackError', t('playbackFailed', { reason: detail }), 'error'))
          },
          undefined,
          () => captionsRef.current,
        )
      }
      const audio = transport.current
      const activeId = previewTime == null ? (playback.playingId ?? null) : captionAtTime(captions, previewTime)
      const start = (caption, options = {}) => {
        notices.clear('playbackError')
        setPreviewTime(null)
        setPlaybackAway(false)
        if (caption && playback.active && activeId === caption.id) {
          audio.stop(true)
          return
        }
        void audio.start(id, caption, captions, { ...options, restart: Boolean(caption) })
      }
      const playCaptionText = caption => start(caption, { continuing: true })
      const seekTo = seconds => {
        notices.clear('playbackError')
        setPreviewTime(null)
        setPlaybackAway(false)
        setSeekTick(tick => tick + 1)
        void audio.seek(id, seconds, captions)
      }
      const player = {
        ...playback,
        available: Boolean(id),
        toggle: () => start(null),
        seek: seekTo,
        preview: seconds => {
          setPreviewTime(seconds == null ? null : Math.max(0, seconds))
          if (seconds != null) setPlaybackAway(false)
        },
        setRate: audio.setRate,
        cycleRate: audio.cycleRate,
        position: audio.position,
      }
      const jumpTimers = React.useRef([])
      const autoScrollUntil = React.useRef(0)
      const scrollTranscriptTo = node => {
        if (!node || typeof node.scrollIntoView !== 'function') return
        autoScrollUntil.current = Date.now() + 900
        node.scrollIntoView(scrollOptions('center'))
      }
      const query = search.trim().toLowerCase()
      const occurrences = []
      if (query) {
        for (const caption of captions) {
          const text = displayText(caption).toLowerCase()
          let at = text.indexOf(query)
          while (at >= 0) {
            occurrences.push({ id: caption.id, at })
            at = text.indexOf(query, at + query.length)
          }
        }
      }
      const safeMatchIndex = occurrences.length > 0 ? Math.min(matchIndex, occurrences.length - 1) : 0
      const currentMatchId = occurrences.length > 0 ? occurrences[safeMatchIndex].id : null
      const showSearch = tab === 'transcript' && captions.length > 0
      const jump = segmentId => {
        const caption = captions.find(item => String(item.id) === String(segmentId))
        setTab('transcript')
        setHighlight(segmentId)
        if (caption) {
          if (playback.active && activeId === caption.id) {
            setPlaybackAway(false)
            scrollTranscriptTo(document.getElementById(domKey('mtg', caption.id)))
          } else {
            playCaptionText(caption)
          }
        }
        jumpTimers.current.push(
          setTimeout(() => {
            const node = document.getElementById(domKey('mtg', segmentId))
            scrollTranscriptTo(node)
          }, 60),
          setTimeout(() => setHighlight(null), 2200),
        )
      }
      const stepMatch = delta => {
        if (occurrences.length === 0) return
        setMatchIndex((safeMatchIndex + delta + occurrences.length) % occurrences.length)
      }
      const updateSearch = value => {
        setSearch(value)
        setMatchIndex(0)
      }
      const toggleRefined = React.useCallback(
        id2 => setOpenRefined(previous => ({ ...previous, [id2]: !previous[id2] })),
        [],
      )
      const copyTranscript = () =>
        void writeClipboard(captions.map(c => `[${fmtTime(c.t0)}] ${displayText(c)}`).join('\n'))
      React.useEffect(() => {
        setOpenRefined({})
        audio.stop()
        return () => audio.stop(true, true)
      }, [audio, id])
      React.useEffect(() => {
        if (tab !== 'transcript') audio.stop()
      }, [audio, tab])
      React.useEffect(() => {
        const timers = jumpTimers.current
        return () => {
          for (const timer of timers) clearTimeout(timer)
        }
      }, [])
      React.useEffect(() => {
        if (!query || occurrences.length === 0) return
        const node = document.getElementById(domKey('mtg', occurrences[safeMatchIndex].id))
        scrollTranscriptTo(node)
      }, [matchIndex, query])
      // Playback and scrubbing keep the matching sentence in view. The effect
      // also runs for a paused seek, so the text moves without starting audio.
      React.useEffect(() => {
        if (!activeId || tab !== 'transcript' || playbackAway) return
        const node = document.getElementById(domKey('mtg', activeId))
        scrollTranscriptTo(node)
      }, [activeId, tab, seekTick, playbackAway])
      /** Remember when the reader manually leaves the playing sentence; do not pull them back. */
      const onTranscriptScroll = element => {
        if (Date.now() < autoScrollUntil.current) return
        if (!activeId || tab !== 'transcript' || !element) {
          if (playbackAway) setPlaybackAway(false)
          return
        }
        const node = document.getElementById(domKey('mtg', activeId))
        let visible = true
        if (
          node &&
          typeof node.getBoundingClientRect === 'function' &&
          typeof element.getBoundingClientRect === 'function'
        ) {
          const rect = node.getBoundingClientRect()
          const box = element.getBoundingClientRect()
          if (box.height > 0) visible = rect.bottom > box.top + 8 && rect.top < box.bottom - 8
        }
        if (!visible !== playbackAway) setPlaybackAway(!visible)
      }
      const returnToPlayback = () => {
        if (!activeId) return
        setPlaybackAway(false)
        scrollTranscriptTo(document.getElementById(domKey('mtg', activeId)))
      }
      return {
        query,
        occurrences,
        safeMatchIndex,
        currentMatchId,
        showSearch,
        search,
        updateSearch,
        stepMatch,
        highlight,
        jump,
        playingId: activeId,
        playbackAway,
        returnToPlayback,
        onTranscriptScroll,
        playCaption: start,
        playCaptionText,
        player,
        showRefined,
        setShowRefined,
        openRefined,
        toggleRefined,
        copyTranscript,
      }
    }
    function usePanel(t, state) {
      const [showSettings, setShowSettings] = React.useState(false)
      const [settingsTab, setSettingsTab] = React.useState('general')
      const [downloadNote, setDownloadNote] = React.useState(null)
      const downloadPart = async part => {
        if (state.status === 'offline') {
          setDownloadNote(t('engineOfflineHint'))
          return
        }
        try {
          const response = await engineRequest('/models/download', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ [part]: true }),
          })
          if (!response.ok) setDownloadNote(`HTTP ${response.status}`)
        } catch (error) {
          setDownloadNote(String(error))
        }
      }
      return { showSettings, setShowSettings, settingsTab, setSettingsTab, downloadNote, downloadPart }
    }
    function useMeetingSession(t, state) {
      const [tab, selectTab] = React.useState('transcript')
      const [panelWidth, setPanelWidth] = React.useState(0)
      const split = panelWidth >= 760
      const rightTab = React.useRef('minutes')
      const setTab = React.useCallback(
        next => {
          if (next === 'notes' || next === 'minutes') rightTab.current = next
          selectTab(split && next === 'transcript' && rightTab.current === 'notes' ? 'notes' : next)
        },
        [split],
      )
      const noticeBoard = useNoticeBoard()
      const book = useMeetingBook(t, tab, setTab, noticeBoard)
      const config = useSettings(t, noticeBoard)
      const captions = book.viewing ? book.viewing.captions : state.captions || []
      const turns = book.viewing
        ? Array.isArray(book.viewing.turns)
          ? book.viewing.turns
          : []
        : Array.isArray(state.turns)
          ? state.turns
          : []
      const speakerNumbers = React.useMemo(() => speakerOrdinals(captions), [captions])
      const speakers = useSpeakers(t, book.viewing, book.loadMeeting, noticeBoard, state)
      const pageRef = React.useRef(null)
      React.useEffect(() => {
        const node = pageRef.current
        if (!node || typeof ResizeObserver === 'undefined') return undefined
        const observer = new ResizeObserver(entries2 => {
          for (const entry of entries2) setPanelWidth(entry.contentRect.width)
        })
        observer.observe(node)
        return () => observer.disconnect()
      }, [])
      const minutes = useMinutes(t, split ? 'minutes' : tab, state, book.viewing, book.loadMeeting, noticeBoard)
      const jobs = useJobs(t, book.viewing, book.loadMeeting, book.loadHistory, config.targets, state, noticeBoard)
      const displayTab = split && tab !== 'library' ? 'transcript' : tab
      const view = useTranscriptView(t, displayTab, state, book.viewing, captions, setTab, noticeBoard)
      const player = view.player
      const panel = usePanel(t, state)
      const library = useLibrary(book.history)
      const editor = useInfoEditor(book, noticeBoard)
      const recognitionTest = useRecognitionTest()
      const recognitionCatalog = useRecognitionCatalog(config.settings.asrBaseUrl)
      const recording = state.status === 'recording'
      const now = useClock(recording)
      const elapsed =
        recording && state.startedAt ? fmtElapsed((now - new Date(state.startedAt).getTime()) / 1000) : null
      const currentMeetingId = book.viewing ? book.viewing.id : meetingKeyOf(state.dir)
      const onScreenId = currentMeetingId
      const liveId = meetingKeyOf(state.dir)
      const onLiveMeeting = !book.viewing || book.viewing.id === liveId
      const currentSummary = book.viewing || (book.history || []).find(meeting => meeting.id === currentMeetingId)
      const recutPair =
        book.viewing && book.viewing.recutOf
          ? { id: book.viewing.recutOf, label: t('openOriginal') }
          : currentSummary && currentSummary.recutId
            ? { id: currentSummary.recutId, label: t('openRecut') }
            : null
      const hasRecut = Boolean(
        book.viewing ? book.viewing.recutOf || book.viewing.recutId : currentSummary && currentSummary.recutId,
      )
      const speakerIds = React.useMemo(() => {
        const ids = new Set()
        for (const caption of captions) {
          const key = speakerKeyOf(caption)
          if (key) ids.add(key)
        }
        return [...ids].sort(
          (a, b) => (speakerNumbers.get(a) ?? Infinity) - (speakerNumbers.get(b) ?? Infinity) || a.localeCompare(b),
        )
      }, [captions, speakerNumbers])
      const speakerIndex = new Map()
      for (const caption of captions) {
        if (caption.speaker == null) continue
        const key = speakerKeyOf(caption)
        const entry = speakerIndex.get(key) ?? { name: '', count: 0 }
        entry.count += 1
        if (!entry.name && caption.speakerName) entry.name = caption.speakerName
        speakerIndex.set(key, entry)
      }
      const lookupSpeakerName = speaker => speakerIndex.get(speaker)?.name ?? ''
      const speakerCountText = speaker => t('segments', { n: speakerIndex.get(speaker)?.count ?? 0 })
      const supportsDiarize = state.diarizationRev !== undefined && state.diarization !== false
      const modelInstalled = name => state.models?.[name] === true
      const translation = state.translation && typeof state.translation === 'object' ? state.translation : null
      const failedTranslations = translation && typeof translation.failed === 'number' ? translation.failed : 0
      const failedDetail = translation && Array.isArray(translation.failedItems) ? translation.failedItems : []
      const statusTargets = Array.isArray(state.translateTo) ? state.translateTo : config.targets
      const pendingTranslations =
        !recording && !book.viewing && statusTargets.length > 0
          ? translation && typeof translation.waiting === 'number'
            ? translation.waiting
            : (state.captions || []).reduce((count, caption) => {
                const map = caption.translations || {}
                const missing = statusTargets.some(lang => lang !== caption.lang && !map[lang])
                return count + (missing ? 1 : 0)
              }, 0)
          : 0
      const retranslate = state.retranslate && typeof state.retranslate === 'object' ? state.retranslate : null
      const retranslateActive = Boolean(retranslate && retranslate.active)
      const countMissing = list =>
        (Array.isArray(list) ? list : []).reduce((count, caption) => {
          const map = caption.translations || {}
          const missing = statusTargets.some(lang => lang !== caption.lang && !map[lang])
          return count + (missing ? 1 : 0)
        }, 0)
      const missingTranslations =
        book.viewing || !translation
          ? countMissing(captions)
          : typeof translation.missing === 'number'
            ? translation.missing
            : countMissing(captions)
      const startMeeting = async () => {
        noticeBoard.clear('startNotice')
        const result = await postControl('/start')
        if (!result.ok) {
          const reason = statusReason(t, result.data && result.data.error, result.status)
          noticeBoard.push(
            eventNotice('startNotice', t('startFailed', { reason }), 'error', {
              title: String((result.data && result.data.error) || `HTTP ${result.status}`),
            }),
          )
          return
        }
        book.setViewing(null)
        setTab('transcript')
      }
      const importer = useImport(t, startMeeting, message =>
        noticeBoard.push(eventNotice('importNotice', message, 'error')),
      )
      const stopMeeting = () => {
        noticeBoard.clear('startNotice')
        void control('stop')
      }
      const recognition = state.recognition
      const recognitionMissing = recognition
        ? recognition.ready === false
          ? recognition.reason === 'no-vad'
            ? t('reasonNoVadModel')
            : recognition.reason === 'no-url'
              ? t('reasonNoAsrUrl')
              : t('reasonNoCoreModel')
          : null
        : state.models && state.models.core === false
          ? t('reasonNoCoreModel')
          : null
      const runningJob = state.refining
        ? t('reasonRefining')
        : state.diarizing
          ? t('reasonDiarizing')
          : state.recutting
            ? t('reasonRecutting')
            : null
      const remoteStatus = state.remoteAudio && state.remoteAudio.status
      const remoteReady = state.remoteAudio ? remoteStatus === 'ready' : Boolean(state.remoteAudioPort)
      const sourceBlocker = captureBlocker({
        micEnabled: config.settings.micEnabled,
        remoteMeeting: config.settings.remoteMeeting,
        remoteStatus,
        remoteReady,
      })
      const sourceReason =
        sourceBlocker === 'no-source'
          ? t('reasonNoSource')
          : sourceBlocker === 'system-starting'
            ? t('remoteAudioStarting')
            : sourceBlocker === 'system-failed'
              ? t('remoteAudioFailed', { reason: (state.remoteAudio && state.remoteAudio.reason) || 'unknown' })
              : sourceBlocker === 'system-unavailable'
                ? t(
                    state.support && state.support.platform === 'darwin' && state.support.systemAudio === false
                      ? 'remoteAudioUnavailable'
                      : 'remoteAudioMissing',
                  )
                : sourceBlocker
                  ? t('reasonSystemNotReady')
                  : null
      const startReason =
        state.status === 'offline'
          ? t('reasonOffline')
          : runningJob
            ? runningJob
            : sourceReason
              ? sourceReason
              : recognitionMissing
                ? recognitionMissing
                : null
      const stopReason = state.status === 'offline' ? t('reasonOffline') : null
      const offline = state.status === 'offline'
      const locale = uiLocale()
      const statusText = recording
        ? t('recording')
        : offline
          ? t('reasonOffline')
          : runningJob
            ? runningJob
            : recognitionMissing
              ? recognitionMissing
              : state.dir
                ? t('statusReady')
                : t('statusIdle')
      const statusTone = offline || recognitionMissing ? 'error' : 'idle'
      const reportBlocked = reason => noticeBoard.push(eventNotice('blockedAction', reason, 'info'))
      const pushEvent = (key, text, tone = 'info', title) => noticeBoard.push(eventNotice(key, text, tone, { title }))
      const liveSummary = (book.history || []).find(meeting => meeting.id === liveId)
      const titleSource = book.viewing || liveSummary || (state.dir ? { id: liveId, startedAt: state.startedAt } : null)
      const mastheadTitle = titleSource
        ? meetingTitleOf(
            titleSource,
            meetingFallbackTitle(titleSource.id, titleSource.startedAt ?? state.startedAt, locale),
          ) || t('untitled')
        : t('meetingTitle')
      const hasRefined = captions.some(caption => Boolean(caption && caption.refined))
      const titleNote = book.viewing ? t('viewingHistory') : null
      const tracks = book.viewing ? book.viewing.tracks : state.tracks || []
      const engineBadge = recognition
        ? {
            label:
              recognition.engine === 'openai-http'
                ? t('engineBadgeHttp', {
                    model: recognition.model || config.settings.asrModel || t('engineModelAuto'),
                  })
                : 'SenseVoice',
            title: recognition.baseUrl || undefined,
          }
        : null
      const missingModelBanner = !recognition
        ? state.models && state.models.core === false
          ? { kind: 'core', text: t('missingCore'), hint: t('missingCoreHint') }
          : null
        : recognition.ready !== false
          ? null
          : recognition.reason === 'no-vad'
            ? { kind: 'vad', text: t('missingVad'), hint: t('missingVadHint') }
            : recognition.reason === 'no-model'
              ? { kind: 'core', text: t('missingCore'), hint: t('missingCoreHint') }
              : null
      React.useEffect(() => {
        if (!book.viewing || !retranslate) return
        if (retranslate.meetingId !== book.viewing.id) return
        void book.loadMeeting(book.viewing.id)
      }, [
        retranslate && retranslate.rev,
        retranslate && retranslate.active,
        book.viewing && book.viewing.id,
        book.loadMeeting,
      ])
      const lastDiarizationRev = React.useRef(state.diarizationRev ?? 0)
      React.useEffect(() => {
        const rev = state.diarizationRev ?? 0
        if (rev === lastDiarizationRev.current) return
        lastDiarizationRev.current = rev
        if (book.viewing) void book.loadMeeting(book.viewing.id)
        void book.loadHistory()
      }, [state.diarizationRev, book.viewing, book.loadMeeting, book.loadHistory])
      React.useEffect(() => {
        book.setConfirming(false)
        speakers.setConfirmDiarizeDelete(false)
      }, [tab, onScreenId])
      const wasGeneratingMinutes = React.useRef(state.minutesGenerating === true)
      React.useEffect(() => {
        const generating = state.minutesGenerating === true
        if (wasGeneratingMinutes.current && !generating) void book.loadHistory()
        wasGeneratingMinutes.current = generating
      }, [state.minutesGenerating, book.loadHistory])
      const entries = []
      if (recording && state.captureError) {
        const captureKey =
          {
            NotAllowedError: 'micPermissionDenied',
            SecurityError: 'micPermissionDenied',
            NotFoundError: 'micNotFound',
            NotReadableError: 'micBusy',
          }[state.captureError] ?? 'micCaptureFailed'
        entries.push({
          key: 'captureFailure',
          tone: 'error',
          text: t('captureFailed', { reason: t(captureKey) }),
          signature: `capture:${state.captureError}:${state.dir || ''}`,
        })
      }
      if (recording && state.remoteSilent && state.remoteMeeting === true) {
        entries.push({
          key: 'remoteSilent',
          tone: 'warning',
          text: t('remoteSilentHint'),
          signature: `remote-silent:${state.dir || ''}`,
        })
      }
      const diarizeId = meetingKeyOf(state.diarizeDir)
      const refineId = meetingKeyOf(state.refineDir)
      const retranslateId = retranslate ? retranslate.meetingId || meetingKeyOf(retranslate.dir) : null
      if (state.diarizing) {
        const progress = state.diarizeProgress
        const percent =
          progress && progress.total > 0 ? Math.min(99, Math.round((progress.done / progress.total) * 100)) : null
        const stageKeys = {
          segmentation: 'diarizeStageSegmentation',
          features: 'diarizeStageFeatures',
          embedding: 'diarizeStageEmbedding',
          clustering: 'diarizeStageClustering',
          reconstruction: 'diarizeStageReconstruction',
          done: 'diarizeStageDone',
        }
        const stageKey = stageKeys[progress?.stage]
        const progressText =
          percent === null
            ? t('diarizing')
            : stageKey
              ? t('diarizingStage', { n: percent, stage: t(stageKey) })
              : t('diarizingProgress', { n: percent })
        entries.push({
          key: 'diarizing',
          tone: 'progress',
          text: progressText + (diarizeId && diarizeId !== onScreenId ? ` · ${diarizeId}` : ''),
          actions: [
            {
              key: 'cancelDiarize',
              label: t('cancel'),
              onClick: async () => {
                const result = await postJson('/diarize/cancel', {})
                if (result.ok && result.data.stopped) {
                  noticeBoard.push(eventNotice('speakerNotice', t('diarizeCancelled'), 'info'))
                }
              },
            },
          ],
        })
      }
      if (
        !state.diarizing &&
        state.speakerQuality &&
        state.speakerQuality.rejected &&
        (!diarizeId || diarizeId === onScreenId)
      ) {
        entries.push({
          key: 'rejected',
          tone: 'warning',
          text: t('diarizeRejected'),
          signature: `rejected:${state.diarizeRev ?? 0}:${diarizeId || ''}:${JSON.stringify(state.speakerQuality)}`,
        })
      }
      if (
        !state.diarizing &&
        state.speakerQuality &&
        state.speakerQuality.timedOut &&
        (!diarizeId || diarizeId === onScreenId)
      ) {
        entries.push({
          key: 'diarizeTimeout',
          tone: 'warning',
          text: t('diarizeTimedOut'),
          signature: `timeout:${state.diarizeRev ?? 0}:${diarizeId || ''}`,
        })
      }
      if (!state.diarizing && state.speakerTracks && (!diarizeId || diarizeId === onScreenId)) {
        for (const source of ['mic', 'remote']) {
          const quality = state.speakerTracks[source]?.quality
          if (!quality || !quality.rejected) continue
          entries.push({
            key: `rejected-${source}`,
            tone: 'warning',
            text: t('diarizeRejectedTrack', { track: t(source === 'mic' ? 'sourceMic' : 'sourceRemote') }),
            signature: `rejected:${source}:${state.diarizeRev ?? 0}:${diarizeId || ''}:${JSON.stringify(quality)}`,
          })
        }
      }
      if (!state.diarizing && (!diarizeId || diarizeId === onScreenId)) {
        const addDiarizeDetail = (key, quality, source) => {
          if (!quality || quality.rejected) return
          const units = Math.max(0, Number(quality.units) || 0)
          const hasAssigned = typeof quality.assigned === 'number' && Number.isFinite(quality.assigned)
          const assigned = hasAssigned ? Math.max(0, Math.min(units, quality.assigned)) : units
          const unknown = hasAssigned ? Math.max(0, units - assigned) : 0
          const mixed = Math.max(0, Number(quality.mixed) || 0)
          const track = source ? `${t(source === 'mic' ? 'sourceMic' : 'sourceRemote')} · ` : ''
          if (unknown > 0 || mixed > 0) {
            entries.push({
              key: `diarizeDetail-${key}`,
              tone: 'info',
              text: t('diarizeDetailHint', { track, assigned, units, unknown, mixed }),
              title: t('diarizeDetailTitle'),
              ttl: 2e4,
              signature: `diarize-detail:${key}:${state.diarizationRev ?? 0}:${diarizeId || ''}:${assigned}:${units}:${unknown}:${mixed}`,
            })
          }
          if (quality.speakerCountMatches === false && Number(quality.requestedSpeakers) > 1) {
            entries.push({
              key: `diarizeCount-${key}`,
              tone: 'info',
              text: t('diarizeCountMismatch', {
                track,
                actual: quality.speakers,
                requested: quality.requestedSpeakers,
              }),
              ttl: 2e4,
              signature: `diarize-count:${key}:${state.diarizationRev ?? 0}:${diarizeId || ''}:${quality.speakers}:${quality.requestedSpeakers}`,
            })
          }
        }
        if (state.speakerQuality) addDiarizeDetail('legacy', state.speakerQuality, null)
        if (state.speakerTracks) {
          for (const source of ['mic', 'remote']) addDiarizeDetail(source, state.speakerTracks[source]?.quality, source)
        }
      }
      if (
        recording &&
        state.remoteMeeting === true &&
        state.remoteAudio &&
        (state.remoteAudio.status === 'failed' || state.remoteAudio.status === 'unavailable')
      ) {
        const remote = state.remoteAudio
        entries.push({
          key: 'remoteAudioDown',
          tone: 'warning',
          text:
            (remote.status === 'unavailable'
              ? t('remoteAudioMissing')
              : t('remoteAudioFailed', { reason: remote.reason || 'unknown' })) +
            (recording && state.micEnabled === false ? ` · ${t('micNotEnabled')}` : ''),
          signature: `remote-audio:${remote.status}:${remote.reason ?? ''}`,
        })
      }
      if (jobs.recutting) {
        const percent = (state.recutProgress && state.recutProgress.percent) || 0
        entries.push({ key: 'recutting', tone: 'progress', text: `${t('recutting')} ${percent}%` })
      }
      if (state.refining) {
        const percent = (state.progress && state.progress.percent) || 0
        entries.push({
          key: 'refining',
          tone: 'progress',
          text:
            refineId && refineId !== onScreenId
              ? t('refiningOn', { id: refineId, n: percent })
              : t('refiningProgress', { n: percent }),
        })
      }
      const skipped = state.skipped && state.skipped.code !== 'off' ? state.skipped : null
      if (skipped && (!skipped.dir || meetingKeyOf(skipped.dir) === onScreenId)) {
        entries.push({
          key: 'skipped',
          tone: skipped.code === 'failed' ? 'error' : 'info',
          text: t('skipped', { reason: skippedReason(t, skipped) }),
          signature: `skipped:${skipped.code}:${skipped.minutes ?? ''}:${skipped.max ?? ''}:${skipped.dir ?? ''}:${state.refineRev ?? 0}`,
        })
      }
      // The engine gives up its oldest waiting captions when the recogniser
      // cannot keep up with a live microphone; the count belongs to this session.
      const droppedCount = Number(state.droppedCaptions) || 0
      if (droppedCount > 0 && onLiveMeeting) {
        entries.push({
          key: 'droppedCaptions',
          tone: 'error',
          text: t('captionsDropped', { n: droppedCount }),
          signature: `dropped:${droppedCount}:${state.dir ?? ''}`,
        })
      }
      if (!recording && onLiveMeeting && failedTranslations > 0) {
        entries.push({
          key: 'failedTranslations',
          tone: 'error',
          text: t('translatingFailed', { n: failedTranslations }),
          title: failedDetail
            .map(
              item =>
                `${item.id}${item.langs && item.langs.length ? ` (${item.langs.join('/')})` : ''}: ${item.reason || ''}`,
            )
            .join('\n'),
          actions: [{ label: t('retryTranslate'), onClick: jobs.retryTranslations }],
          signature: `failed-translations:${failedTranslations}:${translation.retry ?? 0}:${onScreenId || ''}`,
        })
      }
      if (!recording && onLiveMeeting && pendingTranslations > 0) {
        entries.push({
          key: 'pendingTranslations',
          tone: 'progress',
          text: t('translatingPending', { n: pendingTranslations }),
        })
      }
      if (retranslateActive) {
        entries.push({
          key: 'retranslateRunning',
          tone: 'progress',
          text:
            t('retranslateRunning', { done: retranslate.done || 0, total: retranslate.total || 0 }) +
            (retranslateId && retranslateId !== onScreenId ? ` · ${retranslateId}` : ''),
          actions: [{ label: t('retranslateCancel'), onClick: jobs.cancelRetranslate }],
        })
      }
      if (!retranslateActive && missingTranslations > 0) {
        entries.push({
          key: 'missingTranslations',
          tone: 'info',
          text: t('retranslateMissing', { n: missingTranslations }),
          signature: `missing-translations:${missingTranslations}:${onScreenId || ''}`,
        })
      }
      if (
        !retranslateActive &&
        retranslate &&
        (retranslate.failed || 0) > 0 &&
        (!retranslateId || retranslateId === onScreenId)
      ) {
        entries.push({
          key: 'retranslateFailed',
          tone: 'error',
          text: t('retranslateFailed', { n: retranslate.failed }),
          title: (retranslate.failedItems || []).map(item => `${item.id}: ${item.reason || ''}`).join('\n'),
          signature: `retranslate-failed:${retranslate.failed}:${retranslate.rev}`,
        })
      }
      for (const event of noticeBoard.events) {
        if (event.key === 'minutesHint' && tab !== 'minutes' && !split) continue
        if (event.meetingId && event.meetingId !== onScreenId) continue
        entries.push(event)
      }
      const pickedCount = Object.keys(book.selected).filter(id => book.selected[id]).length
      if (book.confirming && pickedCount > 0) {
        entries.push({
          key: 'confirmDeleteMeetings',
          tone: 'confirm',
          text: t('deleteConfirm', { n: pickedCount }),
          actions: [
            { label: t('confirm'), onClick: () => void book.deleteSelected() },
            { label: t('cancel'), onClick: () => book.setConfirming(false) },
          ],
          signature: `confirm-delete:${pickedCount}`,
        })
      }
      if (speakers.confirmDiarizeDelete) {
        entries.push({
          key: 'confirmDiarizeDelete',
          tone: 'confirm',
          text: t('diarizeDeleteConfirm'),
          actions: [
            { label: t('confirm'), onClick: () => void speakers.deleteDiarization() },
            { label: t('cancel'), onClick: () => speakers.setConfirmDiarizeDelete(false) },
          ],
          signature: 'confirm-diarize-delete',
        })
      }
      const noticeView = useNoticeLifecycle(entries, onScreenId)
      const minutesText = book.viewing ? book.viewing.minutes : minutes.minutes
      const hasMinutes = Boolean(minutesText && String(minutesText).trim())
      return {
        tab,
        setTab,
        captions,
        turns,
        recording,
        recutPair,
        hasRecut,
        speakerIds,
        speakerNumbers,
        lookupSpeakerName,
        speakerCountText,
        supportsDiarize,
        modelInstalled,
        failedTranslations,
        failedDetail,
        pendingTranslations,
        retranslate,
        retranslateActive,
        missingTranslations,
        startMeeting,
        stopMeeting,
        importProgress: importer.progress,
        importAudio: importer.run,
        player,
        pageRef,
        split,
        panelWidth,
        displayTab,
        titleSource,
        currentMeetingId,
        copyTranscript: view.copyTranscript,
        startReason,
        stopReason,
        notices: noticeView.notices,
        dismissNotice: noticeView.dismiss,
        hasMinutes,
        elapsed,
        statusText,
        statusTone,
        mastheadTitle,
        titleNote,
        tracks,
        engineBadge,
        hasRefined,
        missingModelBanner,
        locale,
        book,
        config,
        minutes,
        speakers,
        jobs,
        view,
        panel,
        library,
        editor,
        recognitionTest,
        recognitionCatalog,
        reportBlocked,
        pushEvent,
      }
    }
    function MeetingPage(props) {
      const t = tr(props)
      const state = useEngineState()
      const session = useMeetingSession(t, state)
      const {
        tab,
        setTab,
        captions,
        turns,
        recording,
        recutPair,
        hasRecut,
        speakerIds,
        speakerNumbers,
        lookupSpeakerName,
        speakerCountText,
        supportsDiarize,
        modelInstalled,
        retranslate,
        retranslateActive,
        startMeeting,
        stopMeeting,
        importProgress,
        importAudio,
        player,
        pageRef,
        split,
        panelWidth,
        displayTab,
        titleSource,
        currentMeetingId,
        copyTranscript,
        startReason,
        stopReason,
        notices,
        dismissNotice,
        hasMinutes,
        elapsed,
        statusText,
        statusTone,
        mastheadTitle,
        titleNote,
        tracks,
        engineBadge,
        hasRefined,
        missingModelBanner,
        locale,
        book,
        config,
        minutes,
        speakers,
        jobs,
        view,
        panel,
        library,
        editor,
        recognitionTest,
        recognitionCatalog,
        reportBlocked,
        pushEvent,
      } = session
      const notesMeetingId = book.viewing ? book.viewing.id : null
      const meetingNotes = book.viewing ? (book.viewing.notes ?? '') : (state.notes ?? '')
      const meetingQa = book.viewing ? (book.viewing.qa ?? []) : (state.qa ?? [])
      const saveNotes = async text => {
        const result = await postJson('/notes', notesMeetingId ? { id: notesMeetingId, text } : { text })
        return result.ok
      }
      // New notes belong to the moment: recording elapsed time while capturing, else
      // the playback position when reviewing.
      const noteTime = () => {
        if (recording && state.startedAt) {
          const elapsed = (Date.now() - new Date(state.startedAt).getTime()) / 1000
          return Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0
        }
        const played = player.position()
        if (player.active || played > 0) return played
        return 0
      }
      const askAi = async question => {
        await postJson('/ask', notesMeetingId ? { id: notesMeetingId, question } : { question })
      }
      const listRef = React.useRef(null)
      const settingsButtonRef = React.useRef(null)
      const pinnedRef = React.useRef(true)
      const [exportMenuId, setExportMenuId] = React.useState(null)
      React.useEffect(() => {
        if (typeof document === 'undefined' || !document.head) return undefined
        if (document.getElementById(PULSE_ID)) return undefined
        const style = document.createElement('style')
        style.id = PULSE_ID
        style.textContent = CSS
        document.head.appendChild(style)
        return () => {
          if (style.parentNode) style.parentNode.removeChild(style)
        }
      }, [])
      const onListScroll = event => {
        const node = event.currentTarget
        pinnedRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48
        view.onTranscriptScroll(node)
      }
      const meetingKey = book.viewing ? book.viewing.id : state.dir
      const columnPreference = React.useRef(50)
      const lastAnchor = React.useRef({ tab: displayTab, meetingKey })
      React.useEffect(() => {
        const node = listRef.current
        if (!node || displayTab !== 'transcript') return
        if (lastAnchor.current.tab !== displayTab || lastAnchor.current.meetingKey !== meetingKey) {
          lastAnchor.current = { tab: displayTab, meetingKey }
          pinnedRef.current = true
        }
        if (view.query || !pinnedRef.current) return
        node.scrollTop = node.scrollHeight
      }, [captions.length, displayTab, meetingKey])
      const editingId = editor.item ? editor.item.id : null
      React.useEffect(() => {
        if (!editingId || typeof document === 'undefined') return
        const node = document.getElementById(EDITOR_ID)
        if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView(scrollOptions('nearest'))
      }, [editingId])
      const closeSettings = () => {
        const active = typeof document !== 'undefined' ? document.activeElement : null
        if (active && typeof active.blur === 'function') active.blur()
        panel.setShowSettings(false)
        const button = settingsButtonRef.current
        if (button && typeof button.focus === 'function') button.focus()
      }
      const openSettings = settingsTab => {
        if (settingsTab && !SETTINGS_TABS.includes(settingsTab)) settingsTab = 'general'
        if (settingsTab) panel.setSettingsTab(settingsTab)
        panel.setShowSettings(true)
      }
      const rowVisible =
        tab === 'library' ? (library.rows?.length ?? 0) > 0 : Boolean(book.viewing) || captions.length > 0
      const pickedCount = Object.keys(book.selected).filter(id => book.selected[id]).length
      const historyCount = library.rows?.length ?? 0
      const context = []
      if (book.viewing) {
        context.push(
          h('span', { key: 'viewing', style: { ...label2(), ...mono } }, `${t('viewingHistory')} ${book.viewing.id}`),
        )
        context.push(actionButton(t('backToCurrent'), () => book.setViewing(null), { key: 'backToCurrent' }))
      }
      if (recutPair) {
        context.push(
          actionButton(recutPair.label, () => void book.loadMeeting(recutPair.id), {
            key: 'recutPair',
            title: t('recutHint'),
          }),
        )
      }
      if (recording && state.remoteMeeting === true) {
        const remote = state.remoteAudio
        const remoteReady = remote ? remote.status === 'ready' : Boolean(state.remoteAudioPort)
        const remoteInUse = Array.isArray(state.tracks) && state.tracks.includes('remote')
        if (remoteReady && remoteInUse) {
          context.push(
            h(
              'span',
              { key: 'remote', style: { ...chip(), color: T.brand, borderColor: 'transparent', paddingLeft: 0 } },
              t('remoteMeetingOn'),
            ),
          )
        } else if (remote && remote.status !== 'off') {
          context.push(
            h(
              'span',
              { key: 'remote', style: { ...chip(), color: T.warn, borderColor: 'transparent', paddingLeft: 0 } },
              t(recording && state.micEnabled === false ? 'remoteAudioNoSource' : 'remoteAudioFallback'),
            ),
          )
        }
      }
      const actions =
        displayTab === 'notes'
          ? null
          : displayTab !== 'library'
            ? h(MeetingActions, {
                t,
                tab: displayTab,
                state,
                captions,
                recording,
                hasRecut,
                supportsDiarize,
                speakerIds,
                voiceprintCount: speakers.voiceprintCount,
                retranslate,
                retranslateActive,
                targets: config.targets,
                hasMinutes,
                minutesBusy: minutes.busy,
                minutesCancelling: minutes.cancelling,
                onCancelMinutes: minutes.cancelMinutes,
                onDiarize: speakers.diarizeNow,
                onMatchVoiceprints: speakers.matchVoiceprints,
                onAskDeleteDiarization: () => speakers.setConfirmDiarizeDelete(true),
                onRefine: jobs.refineNow,
                onRecut: jobs.recutNow,
                recutting: jobs.recutting,
                onStartRetranslate: jobs.startRetranslate,
                onCopyTranscript: split ? null : view.copyTranscript,
                onRequestMinutes: minutes.requestMinutes,
                onRefreshMinutes: minutes.refreshMinutes,
                onCopyMinutes: minutes.copyMinutes,
                onBlocked: reportBlocked,
              })
            : [
                actionButton(
                  historyCount > 0 && pickedCount === historyCount ? t('selectNone') : t('selectAll'),
                  book.toggleAll,
                  {
                    key: 'selectAll',
                    disabled: historyCount === 0,
                    reason: historyCount === 0 ? t('libraryEmpty') : undefined,
                    onBlocked: reportBlocked,
                  },
                ),
                actionButton(t('refreshHistory'), () => void book.loadHistory(), { key: 'refreshHistory' }),
                actionButton(
                  `${t('deleteSelected')}${pickedCount > 0 ? ` (${pickedCount})` : ''}`,
                  () => book.setConfirming(true),
                  {
                    key: 'deleteSelected',
                    disabled: pickedCount === 0,
                    reason: pickedCount === 0 ? t('reasonSelectMeetings') : undefined,
                    onBlocked: reportBlocked,
                  },
                ),
                historyCount > 0
                  ? actionButton(
                      t('syncMinutes'),
                      () =>
                        void book.syncMinutes().then(result => {
                          if (!result) return
                          const text =
                            result.ok && result.count > 0
                              ? t('syncMinutesDone', { n: result.count, dir: result.dir })
                              : t('syncMinutesNone')
                          pushEvent(
                            'syncNotice',
                            text,
                            result.ok ? 'info' : 'error',
                            result.ok ? undefined : result.error,
                          )
                        }),
                      {
                        key: 'syncMinutes',
                        title: t('syncMinutesHint', { n: pickedCount > 0 ? pickedCount : historyCount }),
                      },
                    )
                  : null,
              ]
      const search = view.showSearch
        ? h(MeetingSearchBox, {
            t,
            search: view.search,
            query: view.query,
            occurrences: view.occurrences,
            safeMatchIndex: view.safeMatchIndex,
            onSearch: view.updateSearch,
            onStep: view.stepMatch,
          })
        : null
      const toggleSelected = (id, checked) => book.setSelected(previous => ({ ...previous, [id]: checked }))
      const toggleExport = id => setExportMenuId(current => (current === id ? null : id))
      const exportRow = (item, format) => {
        setExportMenuId(null)
        void book.exportOne(item, format)
      }
      const viewingLoading = Boolean(book.viewing && book.viewing.loading)
      const content = [
        h(MeetingMasthead, {
          t,
          tab: displayTab,
          onSelectTab: setTab,
          tabs: split ? ['transcript', 'library'] : PAGE_TABS,
          split,
          recording,
          elapsed,
          statusText,
          statusTone,
          title: mastheadTitle,
          titleNote,
          tracks,
          captionCount: captions.length,
          engineBadge,
          hasRefined,
          showRefined: view.showRefined,
          onSetShowRefined: view.setShowRefined,
          onStart: startMeeting,
          onStop: stopMeeting,
          importProgress,
          onImport: importAudio,
          startReason,
          stopReason,
          onBlocked: reportBlocked,
          onOpenSettings: () => openSettings(),
          settingsButtonRef,
        }),
        tab !== 'library' && !panel.showSettings
          ? h(QuickControls, {
              t,
              settings: config.settings,
              state,
              routes: state.llmRoutes,
              onPatch: config.patchSettings,
              onOpenSettings: () => openSettings('recognition'),
              recording,
              recognitionModels: recognitionCatalog.models,
            })
          : null,
        // Context actions and transcript search.
        rowVisible && !viewingLoading && (context.length || actions || search)
          ? h(MeetingActionBar, { context, actions, search })
          : null,
        h(StatusStrip, { t, notices, onDismiss: dismissNotice }),
        missingModelBanner
          ? h(
              'div',
              {
                role: 'status',
                style: {
                  margin: `${space.md}px ${space.lg}px 0`,
                  padding: `${space.sm}px ${space.md}px`,
                  borderRadius: radius.md,
                  border: `1px solid ${COLORS.annotationBorder}`,
                  background: COLORS.warnBg,
                  fontSize: type.sm,
                  lineHeight: 1.6,
                  display: 'flex',
                  alignItems: 'center',
                  gap: space.sm,
                  flexWrap: 'wrap',
                },
              },
              h(
                'div',
                { style: { flex: '1 1 160px', minWidth: 0 } },
                h('span', { style: { fontWeight: 600, color: T.label } }, missingModelBanner.text),
                ' ',
                h('span', { style: label2() }, missingModelBanner.hint),
              ),
              // The banner offers the way out: fetch whatever is missing.
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshm-btn',
                  onClick: () => panel.downloadPart('core'),
                  style: btnSecondary(),
                },
                t('downloadMissing'),
              ),
            )
          : null,
        h(
          'datalist',
          { id: NAME_LIST_ID },
          speakers.nameBook.map(name => h('option', { key: name, value: name })),
        ),
        h(
          'div',
          {
            style: {
              flex: 1,
              minHeight: 0,
              ...(split && tab !== 'library'
                ? { display: 'flex', overflow: 'hidden' }
                : { overflowY: 'auto', padding: `${space.sm}px ${space.lg}px ${space.xl}px` }),
              fontSize: type.md,
              lineHeight: 1.6,
            },
            ref: split && tab !== 'library' ? undefined : listRef,
            onScroll: split && tab !== 'library' ? undefined : onListScroll,
          },
          split && tab !== 'library'
            ? viewingLoading
              ? h('div', { style: { ...label2(), padding: space.xl, textAlign: 'center', flex: 1 } }, t('loading'))
              : h(
                  ReadingColumns,
                  { t, width: panelWidth, preference: columnPreference },
                  h(TranscriptSplitPane, {
                    t,
                    title: mastheadTitle,
                    dateLabel: dateLabelText(
                      meetingDateLabel(
                        titleSource?.id ?? currentMeetingId,
                        titleSource?.startedAt ?? state.startedAt,
                        locale,
                      ),
                    ),
                    wordCount: captions.reduce((sum, caption) => sum + String(caption.text ?? '').length, 0),
                    tags: titleSource?.info?.tags ?? [],
                    turns,
                    captions,
                    status: state.status,
                    view,
                    speakerIds,
                    speakers,
                    player,
                    durationSeconds: titleSource?.durationSeconds ?? null,
                    onCopyTranscript: copyTranscript,
                    listRef,
                    onListScroll,
                  }),
                  h(MeetingRightPane, {
                    t,
                    tab: tab === 'notes' ? 'notes' : 'minutes',
                    onSelect: setTab,
                    minutesProps: {
                      t,
                      minutes: minutes.minutes,
                      audit: book.viewing ? book.viewing.audit : minutes.audit,
                      viewing: book.viewing,
                      onJump: view.jump,
                      onCopy: text => void writeClipboard(text),
                      busy: minutes.busy,
                      onGenerate: () => void minutes.requestMinutes(),
                      onCancel: () => void minutes.cancelMinutes(),
                      cancelling: minutes.cancelling,
                      progress: minutes.progress,
                      meetingKey,
                    },
                    notesProps: {
                      t,
                      meetingKey,
                      meetingId: notesMeetingId,
                      notes: meetingNotes,
                      qa: meetingQa,
                      onSaveNotes: saveNotes,
                      onAsk: askAi,
                      getTime: noteTime,
                    },
                  }),
                )
            : viewingLoading
              ? h('div', { style: { ...label2(), padding: space.xl, textAlign: 'center' } }, t('loading'))
              : tab === 'transcript'
                ? turns.length > 0
                  ? h(DialogueView, {
                      t,
                      turns,
                      captions,
                      status: state.status,
                      query: view.query,
                      highlight: view.highlight,
                      playingId: view.playingId,
                      onPlay: view.playCaption,
                      onPlayText: view.playCaptionText,
                    })
                  : h(TranscriptView, {
                      t,
                      captions,
                      status: state.status,
                      query: view.query,
                      highlight: view.highlight,
                      currentMatchId: view.currentMatchId,
                      playingId: view.playingId,
                      speakerIds,
                      renaming: speakers.renaming,
                      showRefined: view.showRefined,
                      openRefined: view.openRefined,
                      onPlay: view.playCaption,
                      onPlayText: view.playCaptionText,
                      onRenameInput: speakers.renameInput,
                      onRenameCommit: speakers.commitRename,
                      onRenameCancel: speakers.cancelRename,
                      onOpenSpeakerMenu: speakers.openSpeakerMenu,
                      onToggleRefined: view.toggleRefined,
                    })
                : tab === 'minutes'
                  ? h(MinutesPane, {
                      t,
                      minutes: minutes.minutes,
                      audit: book.viewing ? book.viewing.audit : minutes.audit,
                      viewing: book.viewing,
                      onJump: view.jump,
                      meetingKey,
                    })
                  : tab === 'notes'
                    ? h(NotesQaPane, {
                        key: meetingKey,
                        t,
                        meetingId: notesMeetingId,
                        notes: meetingNotes,
                        qa: meetingQa,
                        onSaveNotes: saveNotes,
                        onAsk: askAi,
                        getTime: noteTime,
                      })
                    : h(LibraryPane, {
                        t,
                        rows: library.rows,
                        snippets: library.snippets,
                        query: library.query,
                        filter: library.filter,
                        onFilter: library.setFilter,
                        facets: library.facets,
                        searching: library.searching,
                        searchFailed: library.searchFailed,
                        loaded: library.active || book.history !== null,
                        selected: book.selected,
                        onToggleSelected: toggleSelected,
                        onOpen: book.openMeeting,
                        onEdit: editor.open,
                        exportMenuId,
                        onToggleExport: toggleExport,
                        onExport: exportRow,
                        locale,
                        editor: editor.item
                          ? {
                              item: editor.item,
                              draft: editor.draft,
                              saving: editor.saving,
                              onDraft: editor.update,
                              onAddTag: editor.addTag,
                              onRemoveTag: editor.removeTag,
                              onSave: () => void editor.save(),
                              onClose: editor.close,
                            }
                          : null,
                      }),
        ),
        !split && tab === 'transcript' && view.playbackAway && view.playingId ? h(BackToPlayback, { t, view }) : null,
        !split && tab === 'transcript' && player.available && !viewingLoading
          ? h(PlayerBar, { t, player, total: titleSource?.durationSeconds ?? captions.at(-1)?.t1 ?? 0 })
          : null,
        h(PageFooter, { t, state, settings: config.settings }),
      ]
      return h(
        'div',
        {
          className: PAGE_CLASS,
          ref: pageRef,
          style: { height: '100%', position: 'relative', display: 'flex', flexDirection: 'column' },
        },
        // While the dialog is open the page behind it is inert, so focus and
        // pointer events cannot wander behind the modal (the dialog also wraps Tab).
        h(
          'div',
          {
            inert: panel.showSettings ? true : undefined,
            style: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 },
          },
          ...content,
        ),
        panel.showSettings
          ? h(SettingsDialog, {
              t,
              settings: config.settings,
              settingsTab: panel.settingsTab,
              onSelectTab: panel.setSettingsTab,
              onClose: closeSettings,
              state,
              targets: config.targets,
              onToggleTarget: config.toggleTarget,
              onPatch: config.patchSettings,
              downloadNote: panel.downloadNote,
              onDownload: panel.downloadPart,
              nameBook: speakers.nameBook,
              onRemoveName: speakers.removeName,
              speakerIds,
              speakerNumbers,
              lookupSpeakerName,
              speakerCountText,
              onMergeSpeaker: speakers.mergeSpeaker,
              onRememberVoice: speakers.rememberVoiceprint,
              voiceprintProfiles: speakers.voiceprintProfiles,
              modelInstalled,
              recognitionTest,
              recognitionCatalog,
              onTestRecognition: (baseUrl, model) => void recognitionTest.run(baseUrl, model),
            })
          : null,
        h(SpeakerMenu, {
          t,
          menu: speakers.speakerMenu,
          speakerIds,
          speakerNumbers,
          lookupSpeakerName,
          onClose: () => speakers.setSpeakerMenu(null),
          onAssign: speakers.assignSpeaker,
          onMerge: speakers.mergeSpeaker,
          onRename: speakers.startRename,
        }),
      )
    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        hostCtx = ctx
        ctx.effect(() => ctx.locale.register(NS, DICT), 'meeting: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.effect(
          () =>
            ctx.slots.register(
              {
                name: 'shell.overlay',
                id: 'dsh-meeting-mic',
                order: 60,
              },
              MicrophoneKeeper,
            ),
          'meeting: microphone keeper',
        )
        ctx.effect(
          () =>
            ctx.slots.register(
              {
                name: 'sidebar.panellist',
                id: 'meeting',
                order: 20,
                locale: NS,
                label: () => t('title'),
              },
              MeetingIcon,
            ),
          'meeting: sidebar entry',
        )
        ctx.effect(
          () =>
            ctx.slots.register(
              {
                name: 'main',
                key: 'meeting',
                locale: NS,
              },
              MeetingPage,
            ),
          'meeting: page',
        )
      },
    }
  },
})
