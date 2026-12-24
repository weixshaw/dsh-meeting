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
import { createTextView } from './client/text-view.js'
import { facetsOf, hasLibraryFilter, meetingTitleOf, parseTags, toggleTag } from './client/metadata.js'
import { CAPTURE_WORKLET_SOURCE } from './client/capture-worklet.js'
import { captureSources } from './client/sources.js'
import { turnParagraphs } from './client/paragraphs.js'
import { PASTE_IMAGE_TYPES, imageMarkdown, insertAtSelection, noteImages } from './client/notes-images.js'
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
import * as design from './client/design.js'

window.__ModuleLoader__.load({
  id: 'dsh-meeting-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PORT = DEFAULT_ENGINE_PORT
    const HTTP_ORIGIN = `http://${ENGINE_HOST}:${PORT}`
    const WS_ORIGIN = `ws://${ENGINE_HOST}:${PORT}`
    const NS = 'meeting'
    /** The DSH context, for services the page may call (the directory picker). */
    let hostCtx = null

    // ── styles and shared helpers ──
    const { T, COLORS, SERIF, type, mono, space, radius, optionStyle, disabledStyle } = design
    const ACCENT = design.ACCENT
    const { skippedReason, translationLines, highlightMatches, renderCaptionText, renderMarkdown } = createTextView({
      h,
      LANGS,
      LANG_TAGS,
      domKey,
      stripAnchors,
      theme: COLORS,
      type,
      serif: SERIF,
    })

    /** `React.memo` when the host has it; the test stubs do not. */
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

    // ── notices ──
    /**
     * Track when each notice first appeared, and which ones the user dismissed.
     *
     * The page builds the notices; this hook only decides what is visible, so the
     * strip itself stays a pure view (the offline render test relies on that).
     * A condition notice that disappears and comes back starts its timer again,
     * while a dismissed notice stays hidden until its signature changes.
     */
    function useNoticeLifecycle(entries, onScreenId) {
      const [hidden, setHidden] = React.useState({})
      const [, tick] = React.useState(0)
      const seen = React.useRef(null)
      const present = React.useRef(null)
      // A host React initialises these; the offline render stub does not.
      if (!seen.current) seen.current = new Map()
      if (!present.current) present.current = new Set()
      const now = Date.now()
      const visible = []
      const current = new Set()
      let expiring = false
      for (const entry of entries) {
        // Scoped notices only belong to the meeting on screen; job progress is
        // built without a meeting id so it stays reachable from any tab.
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
    // ── /notices ──

    /** The meeting id a directory names: `<id>` or `<id>/recut`. */
    const meetingKeyOf = dir => {
      if (!dir) return null
      const parts = String(dir).split(/[\\/]/).filter(Boolean)
      const last = parts[parts.length - 1]
      return last === 'recut' && parts.length > 1 ? `${parts[parts.length - 2]}/recut` : last
    }

    /** Event notices get a serial, so setting the same text again shows it again. */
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

    /** `smooth` unless the reader asked for less motion; every scrollIntoView on the page goes through here. */
    const scrollOptions = block => {
      const media = typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia : null
      const reduce = media && media('(prefers-reduced-motion: reduce)').matches
      return { block, behavior: reduce ? 'auto' : 'smooth' }
    }
    // ── transport ──
    // One shared /state store for the whole page: the microphone keeper and the
    // meeting page subscribe to the same poller, requests never overlap, engine
    // broadcasts trigger an early refresh, and long meetings read their full
    // transcript from /meetings/:id instead of the 300-caption /state window.
    const engineStore = {
      state: { status: 'offline', captions: [], count: 0 },
      listeners: new Set(),
      started: false,
      closed: false,
      inFlight: false,
      timer: null,
      refreshTimer: null,
      reconnectTimer: null,
      socket: null,
      session: 0,
      snapshot: '',
      fullDir: null,
      fullCaptions: [],
    }

    /** Hand the current snapshot to every subscriber; one bad listener is isolated. */
    const engineNotify = () => {
      for (const listener of engineStore.listeners) {
        try {
          listener(engineStore.state)
        } catch {}
      }
    }

    /** The full meeting from disk, overlaid with the live `/state` entries. */
    const mergeCaptions = (fresh, full) => {
      if (!Array.isArray(full) || full.length === 0) return fresh
      if (!Array.isArray(fresh) || fresh.length === 0) return full
      const merged = new Map(full.map(caption => [caption.id, caption]))
      for (const caption of fresh) merged.set(caption.id, caption)
      return [...merged.values()]
    }

    /** Poll `/state` once, merge the full transcript in, and notify subscribers. */
    const engineFetch = async () => {
      if (engineStore.inFlight) return
      engineStore.inFlight = true
      try {
        const response = await engineRequest('/state', {
          cache: 'no-store',
          // A hung request must not latch `inFlight` forever and stop the poll.
          signal: AbortSignal.timeout(4000),
        })
        // A live engine answering 4xx/5xx is not an unreachable engine, so keep
        // the last good snapshot instead of blanking the page.
        if (!response.ok) return
        const value = await response.json()
        // Speaker labels/names and refinement text each rewrite the saved
        // transcript; any revision change invalidates the cached full copy.
        if (fullCaptionsStale(engineStore.state, value)) {
          engineStore.fullDir = null
          engineStore.fullCaptions = []
        }
        if (engineStore.fullDir && value.dir !== engineStore.fullDir) {
          engineStore.fullDir = null
          engineStore.fullCaptions = []
        }
        // Re-read the full meeting once the recording stops.
        if (engineStore.state.status === 'recording' && value.status !== 'recording') {
          engineStore.fullDir = null
          engineStore.fullCaptions = []
        }
        // `/state` carries a capped window, so compare the recorded total: only then
        // does "fewer captions than the meeting has" mean the full transcript is needed.
        const recorded = value.countTotal ?? value.count ?? 0
        const missing = value.dir && recorded > (value.captions || []).length
        if (missing && value.dir !== engineStore.fullDir) {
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
          value.captions = mergeCaptions(value.captions, engineStore.fullCaptions)
        }
        // An idle 5 s poll must not re-render the page: compare the snapshot first.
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
      }
      engineNotify()
    }

    /** Coalesce the socket bursts into one refresh at most every 250 ms. */
    const engineRefreshSoon = () => {
      if (engineStore.refreshTimer) return
      engineStore.refreshTimer = setTimeout(() => {
        engineStore.refreshTimer = null
        void engineFetch()
      }, 250)
    }

    /** Open the push socket; a close schedules exactly one stored reconnect. */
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

    /** First subscriber starts the 5 s poll and the socket. */
    const engineStart = () => {
      if (engineStore.started) return
      engineStore.started = true
      engineStore.closed = false
      engineStore.session += 1
      void engineFetch()
      engineStore.timer = setInterval(() => void engineFetch(), 5000)
      engineConnect()
    }

    /** Last unsubscribe stops every timer, including a pending reconnect. */
    const engineStop = () => {
      engineStore.started = false
      engineStore.closed = true
      engineStore.session += 1
      if (engineStore.timer) clearInterval(engineStore.timer)
      engineStore.timer = null
      if (engineStore.refreshTimer) clearTimeout(engineStore.refreshTimer)
      engineStore.refreshTimer = null
      if (engineStore.reconnectTimer) clearTimeout(engineStore.reconnectTimer)
      engineStore.reconnectTimer = null
      try {
        engineStore.socket && engineStore.socket.close()
      } catch {}
      engineStore.socket = null
    }

    /** Subscribe to the store; the returned function also stops the poller. */
    const engineSubscribe = listener => {
      engineStore.listeners.add(listener)
      engineStart()
      listener(engineStore.state)
      return () => {
        engineStore.listeners.delete(listener)
        if (engineStore.listeners.size === 0) engineStop()
      }
    }

    /** The engine snapshot, re-rendering the caller whenever a poll changes it. */
    function useEngineState() {
      const [state, setState] = React.useState(engineStore.state)
      React.useEffect(() => engineSubscribe(setState), [])
      return state
    }

    /** Start or stop the recording; the only fire-and-forget POST left. */
    function control(action) {
      void postControl(`/${action}`)
    }

    /**
     * What the browser may do to the microphone before we see it.
     *
     * `clean` keeps the echo canceller — it subtracts the system audio when speakers
     * are in use — and turns the noise suppressor off: that suppressor is built for
     * calls and gates quiet speech to digital silence. Automatic gain stays on so a
     * quiet room still reaches the engine's level gate; `raw` is for a microphone
     * whose gain is set by hand.
     */
    const MIC_MODES = {
      clean: { echoCancellation: true, noiseSuppression: false, autoGainControl: true },
      raw: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      call: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    }

    /** The constraints for one capture mode and one chosen device. */
    const micConstraints = (mode, deviceId) => ({
      audio: {
        channelCount: 1,
        sampleRate: { ideal: 48000 },
        ...(MIC_MODES[mode] ?? MIC_MODES.clean),
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    })

    /**
     * Open the chosen microphone, falling back to the system default when the saved
     * device is gone: unplugging a headset must not leave the next meeting silent.
     *
     * @param {string} mode
     * @param {string} deviceId
     * @returns {Promise<MediaStream>}
     */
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

    /** Stream the microphone into the engine as PCM16 @16 kHz while recording. */
    function useMicrophone(recording) {
      React.useEffect(() => {
        if (!recording) return undefined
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
        // The AudioWorklet path always sends named source tracks. The old
        // ScriptProcessor fallback keeps the legacy single-stream contract.
        let tracked = false
        let channels = 1
        let sentSamples = 0
        let droppedSamples = 0
        let reconnects = 0
        let keepAlive = null
        let keepAliveGain = null
        // Remote-only recording has no microphone stream to drive the worklet.
        let silentSource = null
        /** The capture device's own label, for the stats line in the engine log. */
        let micLabel = ''
        /** The loudest sample since the last stats frame: proves the level is healthy. */
        let peak = 0
        let remotePeak = 0
        /** Remote chunks the worklet discarded because its bounded queue was full. */
        let remoteDropped = 0
        let lastDropStatsAt = 0
        // Set by startFallback: the audio element and the document own listeners
        // that the disposer below has to remove again.
        let detachAudio = null
        // Optional second socket: the system audio of a remote meeting. Only
        // connect once the engine reports the helper is actually capturing; a
        // failed or still-starting helper must fall back to microphone only.
        const remoteAudioState = engineStore.state.remoteAudio
        const remoteReady =
          remoteAudioState == null ? Boolean(engineStore.state.remoteAudioPort) : remoteAudioState.status === 'ready'
        // What this recording captures: the microphone, the computer output, or both.
        // Microphone off means system audio only: no microphone is opened at all.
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
        /** Queues hold interleaved Int16 values, so the frame budget scales with channel count. */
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

        /** Send the same counters the five-second timer reports, sooner after a loss. */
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
          peak = 0
          remotePeak = 0
          try {
            socket.send(JSON.stringify(payload))
          } catch {}
        }

        /** Remote loss is rare; tell the engine promptly without flooding on one stall. */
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
          // A source-aware capture always runs through AudioWorklet: it owns the
          // shared timeline for the microphone and the computer output. The old
          // ScriptProcessor path stays as a microphone-only compatibility fallback.
          tracked = Boolean(audio.audioWorklet)
          if (!tracked && !micEnabled) {
            console.error('[dsh-meeting] system-audio-only recording needs AudioWorklet')
            return
          }
          // How many channels this capture carries (mic, remote, or both).
          channels = tracked ? Math.max(1, plan.channels) : 1
          const source = stream ? audio.createMediaStreamSource(stream) : null
          void connect()
          // At 16 kHz the graph already gives us the rate the engine wants; any other
          // rate is filtered down on each channel with its own filter history.
          const micResampler = audio.sampleRate === 16000 ? null : createResampler(audio.sampleRate)
          const remoteResampler = audio.sampleRate === 16000 ? null : createResampler(audio.sampleRate)
          // The sidecar always emits 16 kHz. When the graph runs at another rate,
          // expand the remote stream before the worklet so one queued sample still
          // lasts 1/16000 s; the output is resampled back down with the mic below.
          const remoteUpsampler = audio.sampleRate === 16000 ? null : createResampler(16000, audio.sampleRate)

          /** Convert one channel to PCM16 and update its visible capture stats. */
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

          /** Queue interleaved PCM so each flush is a whole number of frames. */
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
                // Only the remote channel is recorded; the silent input just ticks the clock.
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

          // Feed the worklet the raw computer-output samples. It places them on
          // the microphone's timeline; the engine stores both independently.
          if (remotePort) {
            const remoteStillReady = () => {
              const current = engineStore.state
              if (current.remoteAudioPort !== remotePort) return false
              return !current.remoteAudio || current.remoteAudio.status === 'ready'
            }
            const connectRemote = () => {
              if (disposed) return
              // Keep checking state, but never open a socket to a dead helper.
              // A successful retry rotates the token and makes it ready again.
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
            // Remote-only: a zero-valued constant source ticks the worklet at the
            // graph rate; the remote samples arrive through its port.
            silentSource = audio.createConstantSource()
            silentSource.offset.value = 0
            silentSource.start()
            driver = silentSource
          }
          driver.connect(node)
          node.connect(gain)
          gain.connect(audio.destination)

          // A hidden renderer throttles audio work; a quietly playing graph keeps it
          // at full rate without anything audible (20 Hz at about -80 dB).
          keepAlive = audio.createOscillator()
          keepAlive.frequency.value = 20
          keepAliveGain = audio.createGain()
          keepAliveGain.gain.value = 0.0001
          keepAlive.connect(keepAliveGain)
          keepAliveGain.connect(audio.destination)
          keepAlive.start()
        }

        const start = async () => {
          // Read at capture start, not at render: a changed device or mode reaches the
          // microphone with the next meeting rather than restarting this one.
          const { micProcessing, micDeviceId } = engineStore.state
          if (micEnabled) {
            stream = await openMicrophone(micProcessing, micDeviceId)
            if (disposed) return
            const track = stream.getAudioTracks()[0]
            micLabel = track ? track.label : ''
          }
          await startFallback()
        }

        start().catch(error => console.error('[dsh-meeting] microphone unavailable:', error))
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

    /** Invisible keeper: keeps the microphone streaming even when the page is closed. */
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

    // ── ui helpers ──
    // Props in, elements out, at module scope: these are built once per
    // evaluation of the bundle, never per render, and need nothing but props.
    const {
      btnPrimary,
      btnSecondary,
      btnGhost,
      textButton,
      tabActive,
      tabIdle,
      chip,
      chipRemovable,
      chipName,
      card,
      label2,
      hint,
      sectionTitle,
    } = design

    /** A serif heading: the masthead title, the minutes title and the dialog title. */
    const serifTitle = (size, extra = {}) => ({
      fontFamily: SERIF,
      fontSize: size,
      fontWeight: 600,
      lineHeight: 1.3,
      color: T.label,
      ...extra,
    })

    /** The serif heading of a settings section. */
    const section = label => h('div', { style: sectionTitle() }, label)

    /** One settings row: a secondary label column, its control and an optional note beneath. */
    const settingRow = (label, control, options = {}) => {
      // A bare number field takes its accessible name from the row label.
      const named =
        control &&
        control.type === 'input' &&
        control.props &&
        control.props.type === 'number' &&
        !control.props['aria-label'] &&
        typeof label === 'string'
          ? { ...control, props: { ...control.props, 'aria-label': label } }
          : control
      return h(
        'div',
        { key: options.key, style: design.fieldRow() },
        h('span', { style: label2() }, label),
        h('div', { style: { minWidth: 0 } }, named, options.hint ? h('div', { style: hint() }, options.hint) : null),
      )
    }

    /** A settings toggle: a native checkbox inside its label, so the whole row is clickable. */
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

    /**
    /** Text for assistive technology only. */
    const visuallyHidden = Object.freeze({
      position: 'absolute',
      width: 1,
      height: 1,
      overflow: 'hidden',
      clipPath: 'inset(50%)',
      whiteSpace: 'nowrap',
    })

    /**
     * One toolbar/menu button. `size: 'small'` is the speaker-menu variant;
     * `ariaLabel` is for glyph-only labels, where `title` is not announced.
     *
     * A blocked action keeps its slot. Native `disabled` would suppress the
     * pointer events some engines need for a tooltip, so the reason is carried
     * by `aria-disabled`, described by a hidden node, and — when the control is
     * activated anyway — handed to `options.onBlocked`, so the page can say it once.
     */
    const actionButton = (label, onClick, options = {}) => {
      const blocked = options.disabled === true
      const reason = blocked ? (options.reason ?? options.title ?? null) : null
      const reasonId = reason ? domKey('reason', options.key ?? label) : undefined
      const rest =
        options.size === 'small' ? { ...btnGhost(), height: 22, fontSize: type.xs, padding: '0 6px' } : btnGhost()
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

    /**
     * Keep Tab inside a modal dialog: wrap from the last focusable control to
     * the first and back. The page content behind the dialog is inert as well;
     * this is the fallback for a host without `inert`.
     */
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

    /**
     * Left/Right arrow keys on a tablist move between tabs, as the tab pattern
     * expects; `values` lists the tabs in DOM order.
     */
    const tablistKeys = (values, onSelect) => event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      const current = event.target
      const tabs =
        typeof event.currentTarget?.querySelectorAll === 'function'
          ? [...event.currentTarget.querySelectorAll('[role="tab"]')]
          : []
      const at = tabs.indexOf(current)
      if (at < 0) return
      event.preventDefault()
      const step = event.key === 'ArrowRight' ? 1 : values.length - 1
      const next = (at + step) % values.length
      if (tabs[next] && typeof tabs[next].focus === 'function') tabs[next].focus()
      onSelect(values[next])
    }

    /** One page tab: quiet text, an underline for the active one. */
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

    /** One tab of the settings dialog. */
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

    /** The auto option plus one entry per supported language. */
    const languageOptions = autoLabel => [
      h('option', { key: 'auto', value: 'auto', style: optionStyle }, autoLabel),
      ...LANGS.map(lang => h('option', { key: lang.code, value: lang.code, style: optionStyle }, lang.name)),
    ]

    /**
     * A number field. Every one commits on blur: saving per keystroke would send
     * "1" and clamp it back, and clearing the field would snap to the minimum
     * mid-typing. `label` names the field for assistive technology.
     */
    const numberInput = (value, step, min, max, onchange, label = '') =>
      h('input', {
        type: 'number',
        step,
        min,
        max,
        defaultValue: value,
        'aria-label': label || undefined,
        onBlur: event => onchange(Number(event.target.value)),
        style: { ...design.field(), width: 84 },
      })

    /** One row of the model list: name, installed state, download button. */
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

    /** Model picker over the routes the host advertises. */
    const modelSelect = ({ t, value, settingKey, routes, onPatch }) =>
      h(
        'select',
        {
          value,
          onChange: event => void onPatch({ [settingKey]: event.target.value }),
          title: t(settingKey),
          'aria-label': t(settingKey),
          style: { ...design.field(), maxWidth: 220 },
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

    /** Reasoning-level picker; the same five levels for every model. */
    const effortSelect = ({ t, value, settingKey, onPatch }) =>
      h(
        'select',
        {
          value,
          onChange: event => void onPatch({ [settingKey]: event.target.value }),
          title: t(settingKey),
          'aria-label': t(settingKey),
          style: { ...design.field(), maxWidth: 220 },
        },
        EFFORT_LEVELS.map(([level, label]) => h('option', { key: level, value: level, style: optionStyle }, t(label))),
      )

    /** How many preceding captions go along as translation context. */
    const contextSelect = ({ t, value, settingKey, onPatch }) =>
      h(
        'select',
        {
          value: String(value),
          onChange: event => void onPatch({ [settingKey]: Number(event.target.value) }),
          title: t(settingKey),
          'aria-label': t(settingKey),
          style: { ...design.field(), maxWidth: 220 },
        },
        CONTEXT_LEVELS.map(n =>
          h(
            'option',
            { key: n, value: String(n), style: optionStyle },
            n === 0 ? t('contextOff') : t('contextLines', { n }),
          ),
        ),
      )

    /** Label, level and a one-line note on the latency/quality tradeoff. */
    const effortRow = ({ t, label, hint: note, settingKey, value, onPatch }) =>
      settingRow(label, effortSelect({ t, value, settingKey, onPatch }), { key: settingKey, hint: note })

    /** Same layout as the effort rows: label, control, one-line note. */
    const contextRow = ({ t, label, hint: note, settingKey, value, onPatch }) =>
      settingRow(label, contextSelect({ t, value, settingKey, onPatch }), { key: settingKey, hint: note })

    /** A block of prompt text: label, note, then a tall field that saves on blur. */
    const promptField = (t, { label, note, placeholder, value, settingKey, onPatch, rows = 6 }) =>
      h(
        'div',
        { key: settingKey, style: { margin: `${space.sm}px 0` } },
        h(
          'div',
          {
            style: { display: 'flex', alignItems: 'baseline', gap: space.sm, marginBottom: space.xs, flexWrap: 'wrap' },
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
          style: { ...design.textarea(), width: '100%', minHeight: 96 },
        }),
      )

    /** A status dot: the recording one pulses (see the injected CSS), every other state is still. */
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

    // ── views ──
    // A view is a hook-free function component: it takes props and returns
    // elements, so it owns no state and reacts only to what it is handed.
    /** One caption row: play button, speaker label, text, translations, refined. */
    function CaptionRow({
      t,
      caption,
      query,
      highlight,
      currentMatchId,
      playingId,
      speakerIds,
      isRenaming,
      renameValue,
      refinedOpen,
      onPlay,
      onRenameInput,
      onRenameCommit,
      onRenameCancel,
      onOpenSpeakerMenu,
      onToggleRefined,
    }) {
      const liveMatchName = caption.speaker == null ? (caption.voiceMatch?.name ?? null) : null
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
              highlight === caption.id
                ? COLORS.highlight
                : currentMatchId === caption.id
                  ? COLORS.searchMatch
                  : 'transparent',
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
                  style: { ...design.field(), height: 22, width: 96, fontSize: type.xs, padding: '0 6px' },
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
                  caption.speaker == null ? t('speakerUnknown') : captionSpeakerLabel(t, caption),
                ),
        h(
          'div',
          { style: { minWidth: 0, fontSize: type.md, lineHeight: 1.6, color: T.label } },
          h('div', null, renderCaptionText(caption, query)),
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

    /** Rows are props-only, so a tick that changes nothing re-renders nothing. */
    const MemoCaptionRow = memo(CaptionRow)

    /** The caption list, or the reason there is none. */
    /**
     * Sources that the diarizer split into several speakers. On such a track a
     * bare 我 / 对方 would hide that distinction, so the speaker number is shown.
     */
    function numberedSources(turns) {
      const seen = new Map()
      for (const turn of turns) {
        if (turn.speaker === null || turn.speaker === undefined) continue
        const key = turn.source ?? ''
        if (!seen.has(key)) seen.set(key, new Set())
        seen.get(key).add(String(turn.speaker))
      }
      return new Set([...seen].filter(([, speakers]) => speakers.size > 1).map(([key]) => key))
    }

    /** Who a turn belongs to, as the reader should see it. */
    function speakerLabelOf(t, turn, numbered = new Set()) {
      if (turn && turn.name) return String(turn.name)
      const source = turn ? (turn.source ?? '') : ''
      if (turn && turn.speaker !== null && turn.speaker !== undefined && numbered.has(source)) {
        return source === 'remote'
          ? t('speakerRemoteNumbered', { n: turn.speaker })
          : t('speakerNumbered', { n: turn.speaker })
      }
      if (source === 'mic') return t('speakerMe')
      if (source === 'remote') return t('speakerRemote')
      if (turn && turn.speaker !== null && turn.speaker !== undefined) return t('speakerNumbered', { n: turn.speaker })
      return t('speakerLabel')
    }

    /** `text` with every case-insensitive hit of `query` wrapped in a mark, as children. */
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

    /**
     * One speaker turn: the label row names the speaker and the time (which
     * plays the turn from its first caption), the paragraph is the turn's text,
     * translations sit beneath it. The left rule marks the turn; a search hit
     * tints it, and a hit inside the text is marked.
     */
    function DialogueTurn({ t, turn, playingId, highlight, query, onPlay, numbered, captionsById }) {
      const paragraphs = turnParagraphs(turn, captionsById)
      const first = { id: turn.captionIds[0], t0: turn.t0, t1: turn.t1, source: turn.source }
      const playing = playingId === first.id
      const marked = Boolean(highlight) && turn.captionIds.includes(highlight)
      const translations = Object.entries(turn.translations ?? {}).filter(
        ([, line]) => typeof line === 'string' && line.trim(),
      )
      return h(
        'div',
        {
          id: domKey('mtg', first.id),
          style: {
            padding: `${space.sm}px ${space.md}px ${space.sm}px ${space.md}px`,
            marginLeft: space.xs,
            borderLeft: `2px solid ${marked ? COLORS.accent : T.border1}`,
            marginBottom: space.xs,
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
            speakerLabelOf(t, turn, numbered),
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
              style: {
                margin: index === 0 ? 0 : `${space.xs}px 0 0`,
                fontSize: type.md,
                lineHeight: 1.65,
                color: T.label,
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
            markText(para.text, query),
          ),
        ),
        translations.length > 0
          ? h(
              'div',
              { style: { marginTop: space.xs, fontSize: type.sm, lineHeight: 1.6, color: T.label2 } },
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

    /**
     * The meeting as a dialogue: one block per speaker turn, in order. The
     * turns come from the engine (`/state.turns` live, `/meetings/<id>.turns`
     * saved), built from the same captions the caption rows would show.
     */
    function DialogueView({ t, turns, status, query, highlight, playingId, onPlay, captions }) {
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
      const numbered = numberedSources(turns)
      return turns.map(turn =>
        h(DialogueTurn, { key: turn.id, t, turn, playingId, highlight, query, onPlay, numbered, captionsById }),
      )
    }

    function TranscriptView({ t, captions, status, renaming, showRefined, openRefined, ...row }) {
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
          isRenaming,
          renameValue: isRenaming ? renaming.value : '',
          refinedOpen: Boolean(showRefined || openRefined[caption.id]),
        })
      })
    }

    /** Document-level verification state; per-claim annotations live in the minutes body. */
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

    /** The minutes of the meeting on screen, rendered as a document from its markdown. */
    /** The minutes' `## ` sections, keyed for the right pane's tabs. */
    const MINUTES_SECTION_KEYS = [
      ['overview', /^(速览|Overview|概要)$/],
      ['chapters', /^(章节|Chapters|章立て)$/],
      ['qa', /^(问答|Q&A|質疑応答)$/],
      ['metrics', /^(关键指标|Key figures|主要指標)$/],
    ]

    /** Split the minutes Markdown by its `## ` headings; the title and unnamed sections stay in `rest`. */
    function splitMinutesSections(markdown) {
      const parts = { overview: [], chapters: [], qa: [], metrics: [], rest: [] }
      let current = 'rest'
      for (const line of String(markdown ?? '').split('\n')) {
        if (line.startsWith('## ')) {
          const heading = line.slice(3).trim()
          const hit = MINUTES_SECTION_KEYS.find(([, pattern]) => pattern.test(heading))
          current = hit ? hit[0] : 'rest'
        }
        parts[current].push(line)
      }
      return Object.fromEntries(Object.entries(parts).map(([key, lines]) => [key, lines.join('\n').trim()]))
    }

    /** Read a pasted image as a data URL for the upload. */
    const readImageFile = file =>
      new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(reader.error ?? new Error('cannot read image'))
        reader.readAsDataURL(file)
      })

    /** 「笔记与提问」: one's own notes beside the record, and questions to the AI. */
    function NotesQaPane({ t, notes, qa, meetingId = null, onSaveNotes, onAsk }) {
      const [saveState, setSaveState] = React.useState('')
      // The text is local while typing or pasting; a remount (another meeting)
      // falls back to the saved notes prop.
      const [draft, setDraft] = React.useState(null)
      const value = typeof draft === 'string' ? draft : (notes ?? '')
      const areaRef = React.useRef(null)
      const [token, setToken] = React.useState('')
      // An empty string shows an empty input regardless of what a reused slot held.
      const [question, setQuestion] = React.useState(null)
      const questionText = typeof question === 'string' ? question : ''
      const timer = React.useRef(null)
      const latest = React.useRef(notes ?? '')
      const saveRef = React.useRef(onSaveNotes)
      saveRef.current = onSaveNotes
      React.useEffect(() => {
        latest.current = notes ?? ''
      }, [notes])
      // Leaving the pane saves what was typed but not yet committed.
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
      const commit = value => {
        timer.current = null
        setSaveState('saving')
        void Promise.resolve(onSaveNotes(value)).then(ok => setSaveState(ok ? 'saved' : 'failed'))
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
      /** Put a snippet into the notes at the caret (or replace the selection) and save shortly. */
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
      // Pasting an image file uploads it beside the notes and inserts its Markdown.
      const pasteImages = async files => {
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
            insertText(imageMarkdown(name))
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
        void pasteImages(files)
      }
      const imageNames = noteImages(value)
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
          { style: { padding: `${space.sm}px ${space.lg}px`, fontSize: type.sm, fontWeight: 600, color: T.label } },
          t('myNotes'),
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
            ...design.field(),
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
        imageNames.length > 0
          ? h(
              'div',
              { style: { display: 'flex', flexWrap: 'wrap', gap: space.xs, padding: `0 ${space.lg}px ${space.sm}px` } },
              ...imageNames.map(name =>
                token
                  ? h(
                      'a',
                      {
                        key: name,
                        href: imageUrl(name),
                        target: '_blank',
                        rel: 'noopener noreferrer',
                        style: { display: 'block', maxWidth: '100%' },
                      },
                      h('img', {
                        src: imageUrl(name),
                        alt: t('noteImage'),
                        style: {
                          maxWidth: '100%',
                          maxHeight: 180,
                          borderRadius: radius.sm,
                          border: `1px solid ${T.border1}`,
                          display: 'block',
                        },
                      }),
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
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                send()
              }
            },
            style: { ...design.field(), flex: 1, minWidth: 0 },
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

    /** The wide layout's right column: AI minutes, or one's own notes and questions. */
    function MeetingRightPane({ t, minutesProps, notesProps }) {
      // null means minutes; only an explicit notes pick switches.
      const [picked, setPicked] = React.useState(null)
      const tab = picked === 'notes' ? 'notes' : 'minutes'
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
            'aria-label': t('minutes'),
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: space.xs,
              padding: `0 ${space.md}px`,
              borderBottom: `1px solid ${T.border1}`,
            },
          },
          ...tabs.map(([key, label]) =>
            h(
              'button',
              {
                key,
                type: 'button',
                role: 'tab',
                'aria-selected': tab === key ? 'true' : 'false',
                onClick: () => setPicked(key === 'notes' ? 'notes' : null),
                className: 'dshm-btn',
                style: tab === key ? tabActive() : tabIdle(),
              },
              label,
            ),
          ),
        ),
        tab === 'minutes'
          ? h(MinutesSplitPane, minutesProps)
          : h(NotesQaPane, { ...notesProps, key: notesProps.meetingKey }),
      )
    }

    /** The minutes as tabbed sections, the way a notes app shows them beside the record. */
    function MinutesSplitPane({ t, minutes, audit, viewing, onJump, onCopy, busy = false, onGenerate }) {
      const source = viewing ? viewing.minutes : minutes
      const loaded = source !== null
      const hasMinutes = loaded && source.trim().length > 0
      // null means "the first section the minutes have".
      const [section, setSection] = React.useState(null)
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
      const active = tabs.some(([key]) => key === section) ? section : tabs[0]?.[0]
      const shown = hasMinutes ? (active === 'all' ? source : parts[active]) : ''
      const generateLabel = busy ? t('minutesGenerating') : hasMinutes ? t('regenerateMinutes') : t('generateMinutes')
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 } },
        h(
          'div',
          {
            role: 'tablist',
            'aria-label': t('minutes'),
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: space.xs,
              padding: `${space.xs}px ${space.md}px`,
              borderBottom: `1px solid ${T.border1}`,
              flexWrap: 'wrap',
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
                onClick: () => setSection(key),
                className: 'dshm-btn',
                style: active === key ? tabActive() : tabIdle(),
              },
              label,
            ),
          ),
          h('span', { style: { flex: 1 } }),
          // The generate/regenerate control lives on the minutes pane itself: in
          // the two-column layout the page tab is the dialogue, so the tab bar's
          // minutes actions are not on screen. A failed or empty run stays
          // clickable the moment it is no longer generating.
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              onClick: () => {
                if (onGenerate) onGenerate()
              },
              disabled: busy,
              'aria-label': generateLabel,
              style: {
                ...btnSecondary(),
                height: 26,
                padding: '0 10px',
                fontSize: type.sm,
                ...(busy ? disabledStyle : {}),
              },
            },
            generateLabel,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              style: { ...textButton(), color: T.label2, ...(hasMinutes ? {} : disabledStyle) },
              onClick: () => void onCopy(source),
              disabled: !hasMinutes,
            },
            t('copyMinutes'),
          ),
        ),
        h(
          'div',
          {
            style: {
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              padding: `${space.sm}px ${space.lg}px ${space.xl}px`,
              fontSize: type.md,
              lineHeight: 1.7,
            },
          },
          !loaded
            ? h('div', { style: { ...label2(), padding: space.xl, textAlign: 'center' } }, t('loading'))
            : !hasMinutes
              ? h(MinutesPane, { t, minutes, audit, viewing, onJump })
              : h(
                  React.Fragment,
                  null,
                  active === 'all' || active === 'overview' ? h(MinutesAuditNotice, { t, audit }) : null,
                  renderMarkdown(shown, onJump),
                ),
        ),
      )
    }

    /**
     * Play the record from a point, one clip after another, so the left pane
     * has a player bar like a recorder. Pausing stops the current clip;
     * resuming restarts that clip.
     */
    function usePlayer(items, playingId, play, stop) {
      const [active, setActive] = React.useState(false)
      const [index, setIndex] = React.useState(0)
      const [rate, setRate] = React.useState(1)
      const rateRef = React.useRef(1)
      rateRef.current = rate
      const requested = React.useRef(null)
      const started = React.useRef(false)
      React.useEffect(() => {
        if (!active) return undefined
        if (playingId !== null) {
          if (playingId === requested.current) started.current = true
          return undefined
        }
        if (requested.current !== null) {
          // The clip has not begun yet: the token is still being fetched.
          if (!started.current) return undefined
          requested.current = null
          started.current = false
          setIndex(current => current + 1)
          return undefined
        }
        if (index >= items.length) {
          setActive(false)
          return undefined
        }
        const item = items[index]
        if (!item) {
          setIndex(current => current + 1)
          return undefined
        }
        requested.current = item.id
        void play(item)
        return undefined
      }, [active, playingId, index, items, play])
      React.useEffect(
        () => () => {
          if (active) stop()
        },
        [active, stop],
      )
      const toggle = () => {
        if (active) {
          setActive(false)
          stop()
        } else {
          setActive(true)
        }
      }
      const cycleRate = () => setRate(current => (current === 1 ? 1.5 : current === 1.5 ? 2 : 1))
      const current = items[Math.min(index, Math.max(0, items.length - 1))]
      return { active, rate, rateRef, toggle, cycleRate, current }
    }

    /** `meetingDateLabel` gives a date and a time; the header shows both as one line. */
    function dateLabelText(when) {
      if (!when || typeof when === 'string') return String(when ?? '')
      return when.fallback ? String(when.date ?? '') : [when.date, when.time].filter(Boolean).join(' ')
    }

    /** The left column: the record, with its header, search, copy and a player bar. */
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
      const body =
        turns.length > 0
          ? turns.map(turn => ({ id: turn.captionIds[0], t0: turn.t0, t1: turn.t1, source: turn.source }))
          : captions
      const elapsed = player.active && player.current ? player.current.t0 : 0
      const total = durationSeconds ?? (captions.length > 0 ? captions[captions.length - 1].t1 : 0)
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 } },
        h(
          'div',
          { style: { padding: `${space.md}px ${space.lg}px ${space.xs}px`, borderBottom: `1px solid ${T.border1}` } },
          h('div', { style: serifTitle(type.lg, { lineHeight: 1.3 }) }, title),
          h(
            'div',
            {
              style: {
                ...label2(),
                display: 'flex',
                flexWrap: 'wrap',
                gap: `${space.xs}px ${space.md}px`,
                marginTop: space.xs,
                alignItems: 'center',
              },
            },
            h('span', null, dateLabel),
            h('span', null, t('wordCount', { n: wordCount, m: Math.max(1, Math.round(wordCount / 500)) })),
            ...(tags || []).map(tag => h('span', { key: tag, style: chip() }, tag)),
          ),
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: space.sm,
              padding: `${space.xs}px ${space.md}px ${space.xs}px ${space.lg}px`,
              borderBottom: `1px solid ${T.border1}`,
            },
          },
          view.search
            ? h(MeetingSearchBox, {
                t,
                search: view.search,
                query: view.query,
                occurrences: view.occurrences,
                safeMatchIndex: view.safeMatchIndex,
                onSearch: view.updateSearch,
                onStep: view.stepMatch,
              })
            : null,
          h('span', { style: { flex: 1 } }),
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              style: { ...textButton(), color: T.label2 },
              onClick: () => void onCopyTranscript(),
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
              padding: `${space.sm}px ${space.lg}px`,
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
                onRenameInput: speakers.renameInput,
                onRenameCommit: speakers.commitRename,
                onRenameCancel: speakers.cancelRename,
                onOpenSpeakerMenu: speakers.openSpeakerMenu,
                onToggleRefined: view.toggleRefined,
              }),
        ),
        // The player bar: play or pause, the time inside the record, a progress
        // line, and the speed.
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: space.sm,
              padding: `${space.xs}px ${space.lg}px`,
              borderTop: `1px solid ${T.border1}`,
            },
          },
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              'aria-label': player.active ? t('pause') : t('play'),
              onClick: player.toggle,
              disabled: body.length === 0,
              style: {
                ...btnPrimary(),
                width: 32,
                height: 32,
                padding: 0,
                borderRadius: 16,
                ...(body.length === 0 ? disabledStyle : {}),
              },
            },
            player.active ? '❚❚' : '▶',
          ),
          h('span', { style: { ...mono, fontSize: type.sm, color: T.label2 } }, fmtTime(elapsed)),
          h(
            'div',
            { style: { flex: 1, height: 3, borderRadius: 2, background: T.bgLayer2, overflow: 'hidden' } },
            h('div', {
              style: {
                width: `${total > 0 ? Math.min(100, (elapsed / total) * 100) : 0}%`,
                height: '100%',
                background: ACCENT,
              },
            }),
          ),
          h('span', { style: { ...mono, fontSize: type.sm, color: T.label2 } }, fmtTime(total)),
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              style: { ...textButton(), ...mono, color: T.label2 },
              onClick: player.cycleRate,
              'aria-label': t('playSpeed'),
            },
            `${player.rate}x`,
          ),
        ),
      )
    }

    function MinutesPane({ t, minutes, audit, viewing, onJump }) {
      const source = viewing ? viewing.minutes : minutes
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
        h(MinutesAuditNotice, { t, audit }),
        renderMarkdown(source, onJump),
      )
    }

    /** Export formats and the dictionary key that names each one. */
    const EXPORT_FORMATS = [
      ['md', 'exportMd'],
      ['json', 'exportJson'],
      ['srt', 'exportSrt'],
      ['txt', 'exportTxt'],
    ]

    /**
     * The library toolbar: full-text search (debounced by the hook), a project
     * select and tag chips built from the list, a date range, and a reset.
     */
    function LibraryFilters({ t, filter, onFilter, facets, searching, count }) {
      const tags = facets?.tags ?? []
      const dateField = (key, label) =>
        h(
          'label',
          { style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: type.xs, color: T.label2 } },
          label,
          h('input', {
            type: 'date',
            value: filter[key] ?? '',
            'aria-label': label,
            onChange: event => onFilter({ ...filter, [key]: event.target.value }),
            style: { ...design.field(), height: 26, fontSize: type.xs, padding: '0 6px' },
          }),
        )
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: space.sm, marginBottom: space.md } },
        h(
          'div',
          { style: { display: 'flex', gap: space.sm, alignItems: 'center', flexWrap: 'wrap' } },
          h('input', {
            type: 'search',
            value: filter.q ?? '',
            placeholder: t('librarySearchPlaceholder'),
            'aria-label': t('librarySearchPlaceholder'),
            onChange: event => onFilter({ ...filter, q: event.target.value }),
            style: { ...design.field(), flex: '1 1 180px', height: 30 },
          }),
          h(
            'span',
            { style: { ...label2(), ...mono, whiteSpace: 'nowrap' } },
            searching ? t('loading') : t('libraryCount', { n: count }),
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: space.sm, alignItems: 'center', flexWrap: 'wrap' } },
          h(
            'select',
            {
              value: filter.project ?? '',
              'aria-label': t('libraryProject'),
              title: t('libraryProject'),
              onChange: event => onFilter({ ...filter, project: event.target.value }),
              style: { ...design.field(), maxWidth: 160 },
            },
            h('option', { value: '', style: optionStyle }, t('libraryProjectAll')),
            (facets?.projects ?? []).map(project =>
              h('option', { key: project, value: project, style: optionStyle }, project),
            ),
          ),
          dateField('from', t('libraryFrom')),
          dateField('to', t('libraryTo')),
          hasLibraryFilter(filter)
            ? actionButton(t('libraryReset'), () => onFilter({ q: '', project: '', tag: '', from: '', to: '' }), {
                key: 'libraryReset',
              })
            : null,
        ),
        tags.length > 0
          ? h(
              'div',
              { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
              h('span', { style: label2() }, t('libraryTags')),
              ...tags.map(tag =>
                h(
                  'button',
                  {
                    key: tag,
                    type: 'button',
                    'aria-pressed': filter.tag === tag ? 'true' : 'false',
                    onClick: () => onFilter(toggleTag(filter, tag)),
                    className: 'dshm-btn',
                    style: { ...chip(filter.tag === tag ? 'accent' : 'idle'), cursor: 'pointer', font: 'inherit' },
                  },
                  `#${tag}`,
                ),
              ),
            )
          : null,
      )
    }

    /**
     * One saved meeting: serif title, date, duration, badges, tags, project, the
     * search snippet under a matching row, and its edit/export controls.
     */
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
                title: title,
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

    /** The library: filters on top, then one row per saved meeting. */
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
      /** The editor sits directly under the row it edits, so the click that opened it is never far from the fields. */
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
        searchFailed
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

    /**
     * The inline metadata editor for one meeting: title, project, tags as
     * chips, notes. The draft lives in a hook so this view stays hook-free; Save
     * patches the engine and the list is updated optimistically by the caller.
     */
    function MeetingInfoEditor({ t, item, draft, saving, onDraft, onAddTag, onRemoveTag, onSave, onClose }) {
      const fieldStyle = { ...design.field(), width: '100%' }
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
                ...design.field(),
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
            style: { ...design.textarea(), width: '100%', color: T.label },
          }),
        ),
      )
    }

    /** The editor's DOM id, so the page can scroll it into view when it opens. */
    const EDITOR_ID = 'dshm-info-editor'

    /** The tag field's placeholder: how to add the first chip, or how to add more. */
    const tagsPlaceholder = (t, count) => (count === 0 ? t('infoTagsHint') : t('infoTagsAdd'))

    /** The speaker popover: rename, reassign this caption, or merge speakers. */
    function SpeakerMenu({ t, menu, speakerIds, lookupSpeakerName, onClose, onAssign, onMerge, onRename }) {
      if (!menu) return null
      const current = menu.key
      // A person may not be merged across capture sources: those are separate
      // speaker namespaces, even when their local numbers happen to match.
      const menuSpeakerIds = speakerIds.filter(id => parseSpeakerRef(id).source === menu.source)
      const labelFor = id => speakerRefLabel(t, id, lookupSpeakerName(id))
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

    /**
     * The per-meeting actions for the tab on screen: fixed slots, fixed order, so
     * the bar does not reflow between the live meeting and a saved one. An action
     * that cannot run keeps its slot, disabled, with the reason in its tooltip.
     */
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
      // Every slot reports why it is blocked when activated anyway.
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
        // Deleting labels cleans up an existing result; it appears once there is
        // one, and is not one of the fixed slots.
        if (!recording && supportsDiarize && speakerIds.length > 0) {
          buttons.push(
            btn(t('diarizeDelete'), onAskDeleteDiarization, {
              key: 'diarizeDelete',
              disabled: state.diarizing,
              reason: state.diarizing ? t('reasonDiarizing') : undefined,
            }),
          )
        }
        // 精修 (a second recognition pass) and 精切 (re-segmentation) stay engine
        // features but are not offered here: with automatic separation and
        // turn grouping the record reads right without them, and two more
        // buttons with near-identical names only made the bar harder to read.
        // Retranslation is manual by design: it is the only way a finished
        // meeting gains a language added later, or gets a better pass.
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
        buttons.push(
          btn(t('copyTranscript'), onCopyTranscript, {
            key: 'copyTranscript',
            disabled: captions.length === 0,
            reason: captions.length === 0 ? t('reasonNoCaptions') : undefined,
          }),
        )
      } else if (tab === 'minutes') {
        const generatingMinutes = minutesBusy === true || state.minutesGenerating === true
        buttons.push(
          btn(generatingMinutes ? t('minutesGenerating') : t('generateMinutes'), onRequestMinutes, {
            key: 'generate',
            disabled: generatingMinutes,
            reason: generatingMinutes ? t('reasonGenerating') : undefined,
          }),
        )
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

    /** One tone's colour and emphasis, shared by every notice. */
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

    /** One notice: text, its notice-scoped actions, and a dismiss control. */
    function NoticeItem({ t, notice, onDismiss }) {
      // A progress notice has no ×: it would hide the only cancel. A confirmation
      // has its own cancel action, so it needs none either.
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

    /** The one temporary row: progress, results, warnings, errors, confirmations. */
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

    /** Second row: the meeting on screen, its actions, and the transcript search. */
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
          },
        },
        ...context,
        // `actions` is one element (a tab's action component) or an array (the
        // library batch), so it is rendered as a child rather than spread.
        context.length > 0 && actions ? divider() : null,
        actions,
        h('span', { style: { flex: 1 } }),
        search,
      )
    }

    /** The transcript search, right-aligned in the meeting row. */
    function MeetingSearchBox({ t, search, query, occurrences, safeMatchIndex, onSearch, onStep }) {
      return h(
        React.Fragment,
        null,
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
          style: { ...design.field(), width: 200, height: 26 },
        }),
        query
          ? h(
              'span',
              { style: { ...label2(), ...mono } },
              occurrences.length > 0 ? `${safeMatchIndex + 1}/${occurrences.length}` : t('searchNoMatch'),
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

    /** A quiet label for the chips under the title. */
    const mastheadChip = (label, title) => h('span', { title, style: chip() }, label)

    /** The page tabs in order; the tablist's arrow keys walk this list. */
    const PAGE_TABS = ['transcript', 'minutes', 'notes', 'library']
    const SETTINGS_TABS = ['general', 'minutes', 'translate', 'speakers', 'audio']

    /**
     * The editorial masthead. A status line with the pulsing dot and the clock;
     * the meeting's serif title beside the one primary action; the active
     * tracks, the caption count and the engine as chips; then the page tabs as
     * quiet text with an underline for the active one.
     */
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
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: space.sm,
              fontSize: type.xs,
              color: T.label2,
              lineHeight: 1.6,
            },
          },
          statusDot(recording ? ACCENT : statusTone === 'error' ? T.error : T.idle, recording),
          h('span', { style: { color: recording ? COLORS.accentText : T.label2 } }, statusText),
          recording && elapsed != null ? h('span', { style: { ...mono, color: T.label } }, elapsed) : null,
          h('span', { style: { flex: 1 } }),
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
                  style: { ...chip(showRefined ? 'accent' : 'idle'), cursor: 'pointer', font: 'inherit', height: 22 },
                },
                t('showRefined'),
              )
            : null,
          h(
            'button',
            {
              type: 'button',
              ref: settingsButtonRef,
              className: 'dshm-btn',
              title: t('settings'),
              onClick: onOpenSettings,
              style: textButton(),
            },
            t('settings'),
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'flex-start', gap: space.md, marginTop: space.xs } },
          h(
            'h2',
            {
              title: title,
              style: {
                display: 'block',
                margin: 0,
                flex: 1,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                ...serifTitle(type.lg),
              },
            },
            title,
          ),
          // An imported recording goes through the same pipeline as the microphone;
          // while one streams in, the masthead says so instead of offering Start.
          importProgress
            ? h(
                'span',
                { style: { ...label2(), marginRight: space.sm } },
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
                      marginRight: space.sm,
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
              style: recording
                ? { ...btnSecondary(), height: 32, borderColor: COLORS.accentLine, color: COLORS.accentText }
                : { ...btnPrimary(), height: 32 },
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
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: space.xs } },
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
        h(
          'div',
          {
            role: 'tablist',
            'aria-label': t('meetingTitle'),
            onKeyDown: tablistKeys(PAGE_TABS, onSelectTab),
            style: { display: 'flex', marginTop: space.sm },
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
      )
    }

    /** Footer: the engine address, the open folder and the overlay state. */
    function PageFooter({ t, state, settings }) {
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
          { style: { marginLeft: 'auto' } },
          t(settings?.overlayEnabled === false ? 'overlayOff' : 'overlayOn'),
        ),
      )
    }

    /** Settings dialog shell: backdrop, panel, serif heading, tab bar and the active tab. */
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
      lookupSpeakerName,
      speakerCountText,
      onMergeSpeaker,
      onRememberVoice,
      voiceprintProfiles,
      modelInstalled,
      recognitionTest,
      onTestRecognition,
    }) {
      // Every settings page is a tab of the same dialog: nothing is hidden behind
      // a second "advanced settings" entrance.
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
                  onTestRecognition,
                  targets,
                  onToggleTarget,
                })
              : null,
            settingsTab === 'recognition'
              ? h(
                  React.Fragment,
                  null,
                  h(SettingsRecognition, { t, settings, state, onPatch, recognitionTest, onTestRecognition }),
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

    /** A radio card for the engine picker: label, a one-line hint, the whole row clickable. */
    const radioRow = (name, value, checked, label, note, onPick) =>
      h(
        'label',
        {
          key: value,
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            gap: space.sm,
            marginBottom: space.sm,
            padding: `${space.sm}px ${space.md}px`,
            cursor: 'pointer',
            borderRadius: radius.sm,
            border: `1px solid ${checked ? COLORS.accentLine : T.border1}`,
            background: checked ? COLORS.accentTint : 'transparent',
          },
        },
        h('input', {
          type: 'radio',
          name,
          value,
          checked,
          onChange: () => onPick(value),
          style: { marginTop: 3, accentColor: T.brand },
        }),
        h(
          'span',
          { style: { minWidth: 0 } },
          h('span', { style: { display: 'block', color: T.label } }, label),
          note ? h('span', { style: { display: 'block', ...label2() } }, note) : null,
        ),
      )

    /**
     * The recognition tab: which engine, its server settings and a connection
     * test (HTTP engine only), the engine-reported status, the refinement
     * settings, and the advanced group. The test's state lives in the session.
     */
    function SettingsRecognition({ t, settings, state, onPatch, recognitionTest, onTestRecognition }) {
      const engine = settings.asrEngine === 'openai-http' ? 'openai-http' : 'sensevoice'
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
      const testing = recognitionTest?.testing === true
      // The test reads the fields as typed, so an unsaved address is what gets probed.
      const fieldValue = (id, fallback) => {
        const node = typeof document !== 'undefined' ? document.getElementById(id) : null
        const value = node && typeof node.value === 'string' ? node.value.trim() : ''
        return value || fallback
      }
      return h(
        React.Fragment,
        null,
        section(t('engineSection')),
        radioRow(
          'asrEngine',
          'sensevoice',
          engine === 'sensevoice',
          t('engineLocal'),
          t('engineLocalHint'),
          value => void onPatch({ asrEngine: value }),
        ),
        radioRow(
          'asrEngine',
          'openai-http',
          engine === 'openai-http',
          t('engineHttp'),
          t('engineHttpHint'),
          value => void onPatch({ asrEngine: value }),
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
        engine === 'openai-http'
          ? h(
              React.Fragment,
              null,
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
                  style: { ...design.field(), width: '100%', color: T.label },
                }),
                { hint: t('engineBaseUrlHint') },
              ),
              settingRow(
                t('engineModel'),
                h('input', {
                  id: 'dshm-asr-model',
                  type: 'text',
                  defaultValue: settings.asrModel ?? '',
                  placeholder: t('engineModelPlaceholder'),
                  'aria-label': t('engineModel'),
                  spellCheck: false,
                  onBlur: event => void onPatch({ asrModel: event.target.value.trim() }),
                  style: { ...design.field(), width: '100%', color: T.label },
                }),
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
                          h(
                            'div',
                            { style: { ...label2(), ...mono, marginTop: 2, wordBreak: 'break-word' } },
                            test.error,
                          ),
                        ),
                  )
                : null,
            )
          : null,
      )
    }
    /** 精修与高级识别项：常规页不显示，只在高级设置里出现。 */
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
              style: { ...design.field(), maxWidth: 220 },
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

    /** The models tab: the three local downloads; no Whisper under either engine. */
    function SettingsModels({ t, settings, state, onPatch, downloadNote, onDownload, modelInstalled }) {
      const progress =
        state.download && state.download.active
          ? state.download.total > 0
            ? Math.round((state.download.received / state.download.total) * 100) + '%'
            : Math.max(0, Math.round(state.download.received / 1024 / 1024)) + ' MB'
          : null
      const offline = state.status === 'offline'
      // Optional pieces that this host cannot run are left out instead of offering
      // a download that would fail (for example the re-cut on Intel Macs where
      // onnxruntime-node has no darwin/x64 binary).
      const canRecut = !state.support || state.support.recut !== false
      const canDiarize = !state.support || state.support.recut !== false
      // Under the HTTP engine the "core" download is only the VAD, and the
      // SenseVoice file check would wrongly report it missing.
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

    /** The minutes tab: auto-generation, language, model and the extra prompt. */
    /**
     * Import a recorded audio file as a meeting.
     *
     * The page decodes and resamples it to 16 kHz mono with Web Audio, starts a
     * meeting and streams the samples over `/ingest` exactly as the microphone
     * worklet does, so recognition, separation, dialogue and minutes are the
     * same code. Streaming is faster than real time; back-pressure comes from
     * the socket's buffer.
     */
    function useImport(t, startMeeting, onError) {
      const [progress, setProgress] = React.useState(null)
      /** True once the engine is idle and no post-meeting job is writing. */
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
          socket.send(JSON.stringify({ type: 'meta', name: file.name }))
          const chunk = 16000 // one second per frame
          const bytes = new Int16Array(chunk)
          for (let at = 0; at < samples.length; at += chunk) {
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
      /**
       * Import several files one after another. Each waits for the engine to
       * finish the previous meeting's separation before the next starts, so
       * every file gets its own meeting, dialogue and minutes.
       */
      const run = async files => {
        const list = Array.from(files || []).filter(file => file && typeof file.arrayBuffer === 'function')
        for (const [index, file] of list.entries()) {
          setProgress({ name: file.name, sent: 0, total: 1, index: index + 1, count: list.length })
          await streamOne(file)
          // Give finalize a moment to claim the meeting, then wait for the jobs.
          await new Promise(resolve => setTimeout(resolve, 1500))
          for (let wait = 0; wait < 600 && !(await settled()); wait++) {
            await new Promise(resolve => setTimeout(resolve, 1000))
          }
        }
        setProgress(null)
      }
      return { progress, run }
    }

    /** 常规页：录音来源、识别引擎、会议语言、纪要、翻译目标、纪要目录。 */
    function SettingsGeneral({
      t,
      settings,
      state,
      onPatch,
      recognitionTest,
      onTestRecognition,
      targets,
      onToggleTarget,
    }) {
      const pickFolder = async () => {
        const picker = hostCtx && hostCtx.uiWorkspace && hostCtx.uiWorkspace.pickDirectory
        if (typeof picker !== 'function') return
        const picked = await picker.call(hostCtx.uiWorkspace)
        if (typeof picked === 'string' && picked) void onPatch({ minutesDir: picked })
      }
      return h(
        React.Fragment,
        null,
        h(SettingsSources, { t, settings, state, onPatch }),
        h(SettingsRecognition, { t, settings, state, onPatch, recognitionTest, onTestRecognition }),
        settingRow(
          t('meetingLanguage'),
          h(
            'select',
            {
              value: settings.meetingLanguage || 'auto',
              'aria-label': t('meetingLanguage'),
              onChange: event => void onPatch({ meetingLanguage: event.target.value }),
              style: { ...design.field(), maxWidth: 220 },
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
              style: { ...design.field(), flex: 1, minWidth: 0 },
            }),
            h(
              'button',
              { type: 'button', className: 'dshm-btn', style: btnSecondary(), onClick: () => void pickFolder() },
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
              style: { ...design.field(), maxWidth: 220 },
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

    /** The AI correction tab: opt-in switch, model, thinking and the meeting prompt. */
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

    /** The translation tab: targets, the live model, and the retranslation job. */
    function SettingsTranslate({ t, settings, state, targets, onToggleTarget, onPatch }) {
      return h(
        React.Fragment,
        null,
        section(t('translateTargets')),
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

    /** The overlay tab: visibility, size, line count and whether it can be dragged. */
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

    /** The audio tab: input device, what the browser may process, system audio. */
    /** Recording sources: the microphone, the computer output, or both. */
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
          // At least one source stays on; switching the last one off does nothing.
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
        // A microphone plugged in while the dialog is open should appear here too.
        if (media.addEventListener) media.addEventListener('devicechange', refresh)
        return () => {
          live = false
          if (media.removeEventListener) media.removeEventListener('devicechange', refresh)
        }
      }, [])
      // Labels stay blank until the page has held the microphone once; number a blank
      // entry instead of showing an empty option.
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
              style: { ...design.field(), maxWidth: 260 },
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
              style: { ...design.field(), maxWidth: 260 },
            },
            h('option', { value: 'clean', style: optionStyle }, t('micProcessingClean')),
            h('option', { value: 'raw', style: optionStyle }, t('micProcessingRaw')),
            h('option', { value: 'call', style: optionStyle }, t('micProcessingCall')),
          ),
          { hint: t('micProcessingHint') },
        ),
      )
    }

    /** The speakers tab: expected count, per-speaker merge, and the name book. */
    function SettingsSpeakers({
      t,
      settings,
      onPatch,
      nameBook,
      onRemoveName,
      speakerIds,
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
                  speakerRefLabel(t, speaker, lookupSpeakerName(speaker)),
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
                          name: speakerRefLabel(t, speaker, lookupSpeakerName(speaker)),
                        }),
                        onChange: event => {
                          if (event.target.value) void onMergeSpeaker(speaker, event.target.value)
                        },
                        style: { ...design.field(), height: 24, fontSize: type.xs, maxWidth: 160 },
                      },
                      h(
                        'option',
                        { value: '', style: optionStyle },
                        t('speakerMerge', { name: speakerRefLabel(t, speaker, lookupSpeakerName(speaker)) }),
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
                            speakerRefLabel(t, other, lookupSpeakerName(other)),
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

    // ── hooks ──
    // Every hook below is called unconditionally, in a fixed order: the offline
    // render test drives one render pass with a React stub that indexes hooks by
    // call order, so a conditional or reordered hook breaks it.

    /** Copy text; resolves false when the clipboard refuses (no permission, no API). */
    const writeClipboard = async text => {
      if (!text || !navigator.clipboard) return false
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        return false
      }
    }

    /**
     * Event notices raised by an action. Condition notices are rebuilt on every
     * render from `/state`; both streams meet in `useNoticeLifecycle`, which owns
     * the timers and the dismissals. Keyed, so a repeat replaces its predecessor.
     */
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
      // Stable while no event changes: the effects that push notices depend on
      // `push`/`clear`, not on this wrapper.
      return React.useMemo(() => ({ events, push, clear }), [events, push, clear])
    }

    /** Engine settings, the derived translation targets, and the one writer. */
    /**
     * Engine settings, the derived translation targets, and the one writer.
     *
     * A patch is applied at once, then confirmed by the engine; a refused or
     * failed save puts the previous values back and says so on the notice
     * board, like every other writer on the page.
     */
    function useSettings(t, notices) {
      const [settings, setSettings] = React.useState(initialClientSettings)
      React.useEffect(() => {
        void getJson('/settings').then(value => {
          if (value) setSettings(value)
        })
      }, [])
      // The pre-patch values, read synchronously when a save starts.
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
            // The message is said in the page's language; the raw answer rides along.
            throw Object.assign(new Error(reasonText(t, detail)), { detail })
          }
          setSettings(await response.json())
          return true
        } catch (error) {
          // Only the keys this patch touched go back; a later successful patch
          // to another key is left alone.
          const rollback = {}
          for (const key of Object.keys(patch)) rollback[key] = previous[key]
          setSettings(current => ({ ...current, ...rollback }))
          // The raw engine answer rides along as the tooltip.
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

    /** The saved-meeting book: the list, the one on screen, its selection, loaders. */
    function useMeetingBook(t, tab, setTab, notices) {
      const [history, setHistory] = React.useState(null)
      const [viewing, setViewing] = React.useState(null)
      const [selected, setSelected] = React.useState({})
      const [confirming, setConfirming] = React.useState(false)

      const loadHistory = React.useCallback(async () => {
        const value = await getJson('/meetings')
        setHistory(value ? (value.meetings ?? []) : [])
      }, [])

      /**
       * Load one saved meeting into `viewing`. `open` also switches to the
       * transcript tab; the return value is its minutes, so a caller can wait
       * for the text to change.
       */
      const loadMeeting = React.useCallback(
        async (id, options = {}) => {
          // Shown at once, so opening a long meeting reads as "loading", not as an empty transcript.
          setViewing({ id, loading: true, captions: [], minutes: '', audit: null, info: {}, title: null, tracks: [] })
          try {
            const response = await engineRequest(`/meetings/${encodeURIComponent(id)}`, {
              cache: 'no-store',
            })
            if (!response.ok) {
              if (options.open === true) setTab('transcript')
              return null
            }
            const value = await response.json()
            // The detail route also carries the list summary, so the masthead
            // and the metadata editor can name and date the meeting on screen.
            const summary = (value.meeting && typeof value.meeting === 'object' ? value.meeting : {}) || {}
            const next = {
              id,
              captions: value.captions ?? [],
              minutes: value.minutes ?? '',
              audit: value.audit ?? null,
              info: summary.info ?? {},
              title: summary.title ?? null,
              startedAt: summary.startedAt ?? null,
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

      /**
       * Save a meeting's metadata. The list and the meeting on screen take the
       * patch at once; a refusal puts the previous values back and explains why.
       *
       * @param {string} id
       * @param {{title?: string, project?: string, tags?: string[], notes?: string}} patch
       * @returns {Promise<boolean>}
       */
      const saveInfo = async (id, patch) => {
        const before = history
        const beforeViewing = viewing
        const apply = (list, info) =>
          (list ?? []).map(item =>
            item.id === id
              ? {
                  ...item,
                  info: { ...(item.info ?? {}), ...info },
                  // The engine prefers the user's title over the minutes heading.
                  title: info.title || item.title || null,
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
          // The list and the meeting on screen both go back to what the engine still holds.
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

      /** Export one saved meeting as a file; a refusal becomes a notice. */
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

      /** Copy minutes into the notes folder: the picked meetings, or every meeting with minutes. */
      /** Copy minutes into the notes folder: the picked meetings, or every meeting with minutes. */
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
        // Deleting an original removes its re-cut child too, so a page sitting on
        // that child must not keep showing it.
        const deleted = new Set(result.data.deleted || ids)
        if (viewing && (deleted.has(viewing.id) || (viewing.recutOf && deleted.has(viewing.recutOf)))) setViewing(null)
        void loadHistory()
      }

      /** Select every listed meeting, or clear the selection when all are picked. */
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

      /** Open a saved meeting from the history list. */
      const openMeeting = React.useCallback(id => void loadMeeting(id, { open: true }), [loadMeeting])

      // The list feeds two things: the library, and the re-cut pair the
      // action bar offers for the meeting on screen. Load it at mount as well,
      // so a meeting that was never opened from the list still gets its
      // "open re-cut" / "open original" button, then refresh it whenever the
      // library tab opens.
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

    /**
     * The library's filters and search. Typing is debounced to one request per
     * 250 ms; the plain list is shown until a filter is active, then the hits
     * (with their snippets) replace it. A later answer never beats an older one.
     */
    function useLibrary(history) {
      const emptyFilter = { q: '', project: '', tag: '', from: '', to: '' }
      const [filter, setFilter] = React.useState(emptyFilter)
      const [debouncedQ, setDebouncedQ] = React.useState('')
      const [results, setResults] = React.useState(null)
      const [searching, setSearching] = React.useState(false)
      /** A refused or unreachable search: the list says so instead of showing an empty result. */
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
          // null means the engine did not answer; an empty list is a real "no match".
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

    /**
     * The metadata editor's draft. Opening a meeting copies its info into the
     * draft; every keystroke stays local until Save hands it to the book.
     */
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

    /** One connection probe for the recognition tab; the engine answers 200 with `ok: false` on failure. */
    function useRecognitionTest() {
      const [state, setState] = React.useState({ result: null, testing: false })
      const run = async (baseUrl, model) => {
        setState(current => ({ ...current, testing: true }))
        const response = await testRecognition({ baseUrl, model })
        // The engine answers HTTP 200 for a failed probe too, so the body decides.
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

    /** A clock that ticks once a second while active, for the elapsed time in the masthead. */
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

    /** A manual minutes request may wait this long before the page gives up on it. */
    const MINUTES_TIMEOUT_MS = 20 * 60 * 1000

    /**
     * The minutes of the meeting on screen, and the one big generation call.
     *
     * A manual request is a three-state machine (idle → pending → idle) driven by
     * the shared `/state` poll, not by a loop of its own: the engine reports
     * `minutesGenerating`, `minutesError` and `minutesRequest`, so the page only
     * has to notice the transitions and pull the finished file.
     */
    function useMinutes(t, tab, state, viewing, loadMeeting, notices) {
      const [minutes, setMinutes] = React.useState(null)
      const [audit, setAudit] = React.useState(null)
      const pushNotice = notices.push
      const clearNotice = notices.clear
      /**
       * The manual request in flight: `at` is the click time, `before` the text
       * already on screen, `seen` whether the engine has reported generating.
       */
      const [pending, setPending] = React.useState(null)
      /** Synchronous guard for the gap before React renders the disabled button. */
      const requestLock = React.useRef(false)
      const pendingAt = pending ? pending.at : null

      const loadMinutes = React.useCallback(async () => {
        const value = await getJson('/minutes')
        const text = (value && value.minutes) || ''
        setMinutes(text)
        setAudit((value && value.audit) || null)
        return text
      }, [])

      /** Pull the finished file: the meeting on screen may be a saved one. */
      const refreshMinutes = React.useCallback(() => {
        if (viewing) void loadMeeting(viewing.id)
        else void loadMinutes()
      }, [viewing, loadMeeting, loadMinutes])

      const requestMinutes = React.useCallback(async () => {
        if (requestLock.current) return
        const before = viewing ? viewing.minutes : minutes
        const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
        const at = Date.now()
        // Local pending drives the button immediately. The engine will announce
        // the durable generating state over WebSocket, but the page must not look
        // clickable during even a localhost round trip or the host's polling tick.
        requestLock.current = true
        clearNotice('minutesHint')
        setPending({ at, before, seen: false })
        try {
          const response = await engineRequest('/minutes/generate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(viewing ? { id: viewing.id } : {}),
          })
          // A job is already running for this meeting: follow it rather than fail.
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
          // The accepted request keeps `pending` until the engine reports the
          // matching generating/done state; 409 follows an already running job.
        } catch (error) {
          setPending(null)
          pushNotice(eventNotice('minutesHint', String((error && error.message) || error), 'error', { meetingId }))
        } finally {
          requestLock.current = false
        }
      }, [viewing, minutes, state.dir, pushNotice, clearNotice])

      const copyMinutes = () => {
        const source = viewing ? viewing.minutes : minutes
        void writeClipboard(String(source || ''))
      }

      // The shared poll ends the request: an error, a finished job, or a file
      // that has changed since the click. This hook never fetches /state itself.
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

      // A bounded wait from the click: the poll normally ends the request first.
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

      // A viewed meeting keeps refreshing while the engine generates its minutes.
      React.useEffect(() => {
        if (tab !== 'minutes' || !viewing) return undefined
        void loadMeeting(viewing.id)
        if (!state.minutesGenerating) return undefined
        const id = setInterval(() => {
          void loadMeeting(viewing.id)
        }, 2000)
        return () => clearInterval(id)
      }, [tab, viewing && viewing.id, state.minutesGenerating, loadMeeting])

      // Keep the minutes tab live while auto-generation runs.
      // `viewing` is a dependency on purpose: leaving a saved meeting on the
      // Minutes tab must restart the live refresh that was skipped while it was open.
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
        refreshMinutes,
        copyMinutes,
        busy: Boolean(pending) || state.minutesGenerating === true,
      }
    }

    /** Speaker names, the speaker menu, and every way of rewriting a speaker. */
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

      // The name book feeds the rename datalist; it is fetched once per page.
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

      /**
       * Latest rename target, kept out of `commitRename`'s dependencies: a
       * keystroke replaces `renaming` on every render, and a changing callback
       * would rebuild every caption row with it.
       */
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

      /** Typing in the rename field; stable so caption rows can skip a re-render. */
      const renameInput = React.useCallback(value => setRenaming(previous => ({ ...previous, value })), [])
      const cancelRename = React.useCallback(() => setRenaming(null), [])

      /**
       * Open the popover under the chip that was pressed, kept inside the page
       * panel (not the window, which the sidebar does not fill).
       */
      const openSpeakerMenu = React.useCallback((caption, event) => {
        const current = event.currentTarget
        const rect = current.getBoundingClientRect()
        const root = typeof current.closest === 'function' ? current.closest(`.${design.PAGE_CLASS}`) : null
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

      /** Speaker separation is explicit: run it, re-run it, or delete the result. */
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
            }
            // The engine still answers with a sentence here; accept a code too.
            else if (code === 'meeting-recording' || code === 'stop the meeting first') {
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
        // A manual merge must stay inside one source: the canonical IDs are
        // namespaced and crossing them would combine unrelated rows.
        if (left.source !== right.source) return
        await postAction('/speakers/merge', {
          ...(viewing ? { id: viewing.id } : {}),
          from: left.speaker,
          to: right.speaker,
          source: left.source,
        })
        if (viewing) void loadMeeting(viewing.id)
      }

      /** Start editing a speaker name from the menu. */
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

    /** A manual refine may run this long before the page stops waiting for it. */
    const REFINE_TIMEOUT_MS = 60 * 60 * 1000

    /** Engine jobs the page only starts, cancels or retries: refine, re-cut, retranslate. */
    function useJobs(t, viewing, loadMeeting, loadHistory, targets, state, notices) {
      const [refinePending, setRefinePending] = React.useState(null)
      // The `/recut` response arrives only after the whole job finishes. Keep a
      // local pending flag so the click immediately reads as busy and cannot
      // queue a second request while the engine has not reported back yet.
      const [recutPending, setRecutPending] = React.useState(false)
      const recutInFlight = React.useRef(false)
      const recutting = state.recutting === true || recutPending
      const refinePendingAt = refinePending ? refinePending.at : null
      const refinePendingId = refinePending ? refinePending.id : null
      const pushNotice = notices.push
      const clearNotice = notices.clear
      const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)

      /** Engine error codes, said in the page's language; an unknown code stays visible as detail. */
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

      /** Refine the meeting on screen; a saved meeting is named by its id. */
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

      // The engine bumps refineRev when the pass ends, whether it wrote text or
      // failed, so the page follows the job instead of guessing from `refining`.
      React.useEffect(() => {
        if (!refinePending) return
        if ((state.refineRev ?? 0) <= refinePending.revAt) return
        const target = refinePending.id
        const skipped = state.skipped
        const failed = skipped && skipped.code === 'failed' && (!target || meetingKeyOf(skipped.dir) === target)
        setRefinePending(null)
        // A failed pass is already reported by the `skipped` condition notice;
        // pushing a second error here would say the same thing twice.
        if (failed) return
        pushNotice(
          eventNotice('refineNotice', target ? t('refineDone', { id: target }) : t('refineDoneCurrent'), 'success', {
            meetingId: target,
          }),
        )
        if (target) void loadMeeting(target)
        void loadHistory()
      }, [state.refineRev, state.refining, state.skipped, refinePending, loadMeeting, loadHistory, t, pushNotice])

      // A page that outlives a wedged job must not keep a pending refine forever.
      React.useEffect(() => {
        if (refinePendingAt === null) return undefined
        const id = setTimeout(() => {
          setRefinePending(null)
          pushNotice(eventNotice('refineNotice', t('refineFailed'), 'error', { meetingId: refinePendingId }))
        }, REFINE_TIMEOUT_MS)
        return () => clearTimeout(id)
      }, [refinePendingAt, refinePendingId, t, pushNotice])

      /** Clears the failure list and retries the captions it lists. */
      const retryTranslations = () => {
        void engineRequest('/translate/retry', { method: 'POST' })
          .then(() => engineRefreshSoon())
          .catch(() => {})
      }

      /** Engine error codes for a retranslation, said in the page's language. */
      const retranslateErrorText = code =>
        ({
          'meeting-recording': t('retranslateRecording'),
          'nothing-to-translate': t('retranslateNothing'),
          'no-targets': t('retranslateNoTargets'),
          'already-running': t('retranslateAlready'),
        })[code] ?? reasonText(t, code, 'retranslateNothing')

      /**
       * Retranslate the meeting on screen with the retranslation model. This is
       * the only path that fills a language added after the meeting, or redoes a
       * translation; nothing about it is automatic.
       */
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

      /**
       * Re-cut the whole recording in the engine and open the result.
       *
       * Nothing is decided here: the engine re-segments, re-transcribes and
       * writes a new meeting beside the original, and the page just waits for it
       * (progress arrives through /state) and then jumps to the new meeting.
       */
      const recutNow = async () => {
        if (recutInFlight.current) return
        recutInFlight.current = true
        setRecutPending(true)
        clearNotice('recutNote')
        try {
          const result = await postJson('/recut', viewing ? { id: viewing.id } : {})
          // A refused re-cut carries the reason in the body, so a non-2xx answer
          // is reported as a failure rather than parsed as a success.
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
          // The page jumps to the new meeting, so the success note is not scoped to
          // the original or it would be filtered out before it could be read.
          pushNotice(eventNotice('recutNote', t('recutDone', { id: payload.id }), 'success'))
          const ai = payload.aiCorrections
          if (ai && Number(ai.missed) > 0) {
            pushNotice(eventNotice('recutAiMissed', t('recutAiMissed', { n: ai.missed }), 'info', { ttl: 20000 }))
          }
          void loadHistory()
          // Show the result rather than leaving the user to find it in history.
          void loadMeeting(payload.id)
        } finally {
          setRecutPending(false)
          recutInFlight.current = false
        }
      }

      return { retryTranslations, refineNow, startRetranslate, cancelRetranslate, recutNow, recutting }
    }

    /** Transcript search, playback, refined rows, and the scroll that follows them. */
    function useTranscriptView(t, tab, state, viewing, captions, setTab, rateRef) {
      const [search, setSearch] = React.useState('')
      const [matchIndex, setMatchIndex] = React.useState(0)
      const [highlight, setHighlight] = React.useState(null)
      const [showRefined, setShowRefined] = React.useState(false)
      const [openRefined, setOpenRefined] = React.useState({})
      const [playingId, setPlayingId] = React.useState(null)
      const audioRef = React.useRef(null)
      /** Pending `jump()` timers, cleared when the page goes away. */
      const jumpTimers = React.useRef([])

      /** Transcript search: one entry per occurrence, in reading order. */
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

      /** The meeting folder id: the one being viewed, or the current one. */
      const clipMeetingId = () => {
        if (viewing) return viewing.id
        if (!state.dir) return null
        return String(state.dir).split(/[\\/]/).pop() || null
      }

      const stopPlayback = () => {
        const audio = audioRef.current
        if (audio) {
          audio.onended = null
          audio.onerror = null
          try {
            audio.pause()
          } catch {}
          audio.removeAttribute?.('src')
          try {
            audio.load()
          } catch {}
        }
        audioRef.current = null
        setPlayingId(null)
      }

      /** Play one caption; the engine slices the recording so the line ends by itself. */
      const playCaption = React.useCallback(
        async caption => {
          if (playingId === caption.id) {
            stopPlayback()
            return
          }
          const id = clipMeetingId()
          if (!id) return
          stopPlayback()
          const token = await getEngineToken()
          const url =
            `${HTTP_ORIGIN}/meetings/${encodeURIComponent(id)}/clip` +
            `?t0=${encodeURIComponent(caption.t0)}&t1=${encodeURIComponent(caption.t1)}` +
            (sourceOfCaption(caption) ? `&source=${encodeURIComponent(sourceOfCaption(caption))}` : '') +
            `&token=${encodeURIComponent(token)}`
          const audio = new Audio(url)
          audioRef.current = audio
          // The player bar's speed applies to every clip it starts.
          const rate = Number(rateRef && rateRef.current)
          if (rate > 0) audio.playbackRate = rate
          audio.onended = () => {
            if (audioRef.current === audio) {
              audioRef.current = null
              setPlayingId(null)
            }
          }
          audio.onerror = () => {
            if (audioRef.current === audio) {
              audioRef.current = null
              setPlayingId(null)
            }
          }
          setPlayingId(caption.id)
          const started = audio.play()
          if (started && typeof started.catch === 'function') {
            started.catch(() => {
              if (audioRef.current === audio) {
                audioRef.current = null
                setPlayingId(null)
              }
            })
          }
        },
        [playingId, viewing, state.dir, rateRef],
      )

      /** Scroll to a segment and flash it; the timers die with the page. */
      const jump = segmentId => {
        setTab('transcript')
        setHighlight(segmentId)
        jumpTimers.current.push(
          setTimeout(() => {
            const node = document.getElementById(domKey('mtg', segmentId))
            if (node && node.scrollIntoView) node.scrollIntoView(scrollOptions('center'))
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
        id => setOpenRefined(previous => ({ ...previous, [id]: !previous[id] })),
        [],
      )

      const copyTranscript = () =>
        void writeClipboard(captions.map(c => `[${fmtTime(c.t0)}] ${displayText(c)}`).join('\n'))

      // A different meeting starts from a clean slate: no clip, no open refined rows.
      React.useEffect(() => {
        setOpenRefined({})
        stopPlayback()
        return () => {
          const audio = audioRef.current
          if (audio) {
            try {
              audio.pause()
            } catch {}
          }
          audioRef.current = null
        }
      }, [viewing && viewing.id, state.dir])

      React.useEffect(() => {
        const timers = jumpTimers.current
        return () => {
          for (const timer of timers) clearTimeout(timer)
        }
      }, [])

      React.useEffect(() => {
        if (!query || occurrences.length === 0) return
        const node = document.getElementById(domKey('mtg', occurrences[safeMatchIndex].id))
        if (node && node.scrollIntoView) node.scrollIntoView(scrollOptions('center'))
      }, [matchIndex, query])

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
        playingId,
        playCaption,
        stop: stopPlayback,
        showRefined,
        setShowRefined,
        openRefined,
        toggleRefined,
        copyTranscript,
      }
    }

    /** The settings dialog: open state, active tab, and model downloads. */
    function usePanel(t, state) {
      const [showSettings, setShowSettings] = React.useState(false)
      // Recognition is the first tab and the one this fork is about.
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

    /**
     * The whole page session: one hook per concern, plus the derived view data
     * they need. Views get values and callbacks from here, never raw setters.
     */
    function useMeetingSession(t, state) {
      const [tab, setTab] = React.useState('transcript')
      const noticeBoard = useNoticeBoard()
      const book = useMeetingBook(t, tab, setTab, noticeBoard)
      const config = useSettings(t, noticeBoard)
      const captions = book.viewing ? book.viewing.captions : state.captions || []
      // The dialogue reading of those captions: the saved meeting's own turns,
      // else the live meeting's from /state. An engine without turns falls back
      // to caption rows.
      const turns = book.viewing
        ? Array.isArray(book.viewing.turns)
          ? book.viewing.turns
          : []
        : Array.isArray(state.turns)
          ? state.turns
          : []
      const speakers = useSpeakers(t, book.viewing, book.loadMeeting, noticeBoard, state)
      // Two columns once the panel is wide enough: the record on the left, the
      // minutes on the right. A narrow sidebar keeps the stacked tabs. The page
      // root (MeetingPage) carries the ref the observer watches.
      const pageRef = React.useRef(null)
      const [panelWidth, setPanelWidth] = React.useState(0)
      React.useEffect(() => {
        const node = pageRef.current
        if (!node || typeof ResizeObserver === 'undefined') return undefined
        const observer = new ResizeObserver(entries => {
          for (const entry of entries) setPanelWidth(entry.contentRect.width)
        })
        observer.observe(node)
        return () => observer.disconnect()
      }, [])
      const split = panelWidth >= 760
      // In two columns the minutes are on screen whatever the tab says.
      const minutes = useMinutes(t, split ? 'minutes' : tab, state, book.viewing, book.loadMeeting, noticeBoard)
      const jobs = useJobs(t, book.viewing, book.loadMeeting, book.loadHistory, config.targets, state, noticeBoard)
      // The player bar's speed; the view reads it when it starts a clip.
      const rateRef = React.useRef(1)
      const view = useTranscriptView(t, tab, state, book.viewing, captions, setTab, rateRef)
      // The record's player: turns in the dialogue view, captions otherwise.
      const playerItems =
        turns.length > 0
          ? turns.map(turn => ({ id: turn.captionIds[0], t0: turn.t0, t1: turn.t1, source: turn.source }))
          : captions
      const player = usePlayer(playerItems, view.playingId, view.playCaption, view.stop)
      const panel = usePanel(t, state)
      const library = useLibrary(book.history)
      const editor = useInfoEditor(book, noticeBoard)
      const recognitionTest = useRecognitionTest()

      // ── derived view data ──
      const recording = state.status === 'recording'
      const now = useClock(recording)
      const elapsed =
        recording && state.startedAt ? fmtElapsed((now - new Date(state.startedAt).getTime()) / 1000) : null
      // A re-cut is a subdirectory of its original and is addressed as
      // `<original>/recut`, so the pair is a switch between two meeting ids.
      const currentMeetingId = book.viewing ? book.viewing.id : meetingKeyOf(state.dir)
      const onScreenId = currentMeetingId
      const liveId = meetingKeyOf(state.dir)
      // Whether the panel is showing the live meeting (no saved meeting is open,
      // or the open one is the live one), which is what the live counters describe.
      const onLiveMeeting = !book.viewing || book.viewing.id === liveId
      // A viewed meeting carries its own pair ids; the live one is read from the
      // history summary (loaded when the page mounts and refreshed on that tab).
      const currentSummary = book.viewing || (book.history || []).find(meeting => meeting.id === currentMeetingId)
      const recutPair =
        book.viewing && book.viewing.recutOf
          ? { id: book.viewing.recutOf, label: t('openOriginal') }
          : currentSummary && currentSummary.recutId
            ? { id: currentSummary.recutId, label: t('openRecut') }
            : null
      // "Generate" when there is no re-cut yet, "re-cut" when there is one to
      // replace; a re-cut on screen is itself the version that would be replaced.
      const hasRecut = Boolean(
        book.viewing ? book.viewing.recutOf || book.viewing.recutId : currentSummary && currentSummary.recutId,
      )
      // Stable across an idle poll, so a memoised caption row can skip the render.
      const speakerIds = React.useMemo(() => {
        const ids = new Set()
        for (const caption of captions) {
          const key = speakerKeyOf(caption)
          if (key) ids.add(key)
        }
        const rank = source => (source === 'mic' ? 0 : source === 'remote' ? 1 : 0)
        return [...ids].sort((a, b) => {
          const left = parseSpeakerRef(a)
          const right = parseSpeakerRef(b)
          return rank(left.source) - rank(right.source) || left.speaker - right.speaker
        })
      }, [captions])
      /**
       * One scan per render instead of one per caption row: the first name given
       * to a speaker, and how many captions that speaker owns.
       */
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
      // An engine from before the manual-separation change has no /diarize route,
      // and one built without the model reports diarization: false.
      const supportsDiarize = state.diarizationRev !== undefined && state.diarization !== false
      /** Whether the engine reports a downloaded model for `name`. */
      const modelInstalled = name => state.models?.[name] === true

      // Translation progress over the whole meeting, as reported by the engine.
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

      // Manual retranslation: its own job, model and progress. The engine owns the
      // state so a page reload does not lose the run.
      const retranslate = state.retranslate && typeof state.retranslate === 'object' ? state.retranslate : null
      const retranslateActive = Boolean(retranslate && retranslate.active)
      /**
       * What the retranslation button would cover: a line is missing when any
       * current target is absent, whichever language was added when. Counted on
       * the meeting on screen, which may be a saved one rather than the live one.
       */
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

      // ── recording control (plugin-level, works whatever is on screen) ──
      const startMeeting = async () => {
        noticeBoard.clear('startNotice')
        const result = await postControl('/start')
        if (!result.ok) {
          // The engine answers a code (models-missing, refining, diarizing, recutting); unknown ones stay visible.
          const reason = statusReason(t, result.data && result.data.error, result.status)
          noticeBoard.push(
            eventNotice('startNotice', t('startFailed', { reason }), 'error', {
              title: String((result.data && result.data.error) || `HTTP ${result.status}`),
            }),
          )
          return
        }
        // A new recording is the live meeting now: leave the saved-meeting view and
        // show it, which is what "start" means from the history tab.
        book.setViewing(null)
        setTab('transcript')
      }
      // An uploaded recording: decoded here, streamed to the engine like a microphone.
      const importer = useImport(t, startMeeting, message =>
        noticeBoard.push(eventNotice('importNotice', message, 'error')),
      )
      const stopMeeting = () => {
        noticeBoard.clear('startNotice')
        void control('stop')
      }
      // Readiness follows the configured engine when the engine reports it; an
      // older engine without the field keeps the SenseVoice file check.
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
      // A job that writes the live transcript (refine, speaker separation, re-cut)
      // is one running thing; the status line names it and Start waits for it.
      const runningJob = state.refining
        ? t('reasonRefining')
        : state.diarizing
          ? t('reasonDiarizing')
          : state.recutting
            ? t('reasonRecutting')
            : null
      const startReason =
        state.status === 'offline'
          ? t('reasonOffline')
          : runningJob
            ? runningJob
            : config.settings.micEnabled === false && config.settings.remoteMeeting !== true
              ? t('reasonNoSource')
              : recognitionMissing
                ? recognitionMissing
                : null
      const stopReason = state.status === 'offline' ? t('reasonOffline') : null

      // ── masthead: status line, title, tracks and engine badge ──
      const offline = state.status === 'offline'
      // Dates follow the DSH page's language when it declares one.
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
      /** A disabled control explains itself on the notice board when it is activated anyway. */
      const reportBlocked = reason => noticeBoard.push(eventNotice('blockedAction', reason, 'info'))
      /** A one-off event notice for actions driven from the page (the library's sync). */
      const pushEvent = (key, text, tone = 'info', title) => noticeBoard.push(eventNotice(key, text, tone, { title }))
      // The title on screen: the open meeting's own, else the live meeting's,
      // else a date, else the page's name while nothing has been recorded.
      const liveSummary = (book.history || []).find(meeting => meeting.id === liveId)
      const titleSource = book.viewing || liveSummary || (state.dir ? { id: liveId, startedAt: state.startedAt } : null)
      const mastheadTitle = titleSource
        ? meetingTitleOf(
            titleSource,
            meetingFallbackTitle(titleSource.id, titleSource.startedAt ?? state.startedAt, locale),
          ) || t('untitled')
        : t('meetingTitle')
      // Refined text exists only after a second pass; the switch waits for it.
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
      // The missing-model banner follows the configured engine: SenseVoice
      // needs the full download, the HTTP engine only the small VAD.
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

      // A retranslation of a viewed meeting writes that meeting's own file, so the
      // page follows the job instead of waiting for the next manual refresh.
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

      // A speaker pass on a viewed meeting writes that meeting's transcript; the
      // engine bumps diarizationRev, which is the page's cue to read it again.
      const lastDiarizationRev = React.useRef(state.diarizationRev ?? 0)
      React.useEffect(() => {
        const rev = state.diarizationRev ?? 0
        if (rev === lastDiarizationRev.current) return
        lastDiarizationRev.current = rev
        if (book.viewing) void book.loadMeeting(book.viewing.id)
        void book.loadHistory()
      }, [state.diarizationRev, book.viewing, book.loadMeeting, book.loadHistory])

      // A confirmation belongs to the screen that raised it; navigating away is
      // the same as cancelling, so it cannot delete something no longer shown.
      React.useEffect(() => {
        book.setConfirming(false)
        speakers.setConfirmDiarizeDelete(false)
      }, [tab, onScreenId])

      // A finished minutes pass gives the meeting its history title; refresh the
      // list on the falling edge so it appears without reopening the tab.
      const wasGeneratingMinutes = React.useRef(state.minutesGenerating === true)
      React.useEffect(() => {
        const generating = state.minutesGenerating === true
        if (wasGeneratingMinutes.current && !generating) void book.loadHistory()
        wasGeneratingMinutes.current = generating
      }, [state.minutesGenerating, book.loadHistory])

      // ── notices: jobs in progress, conditions, events, confirmations ──
      const entries = []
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
              ttl: 20000,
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
              ttl: 20000,
              signature: `diarize-count:${key}:${state.diarizationRev ?? 0}:${diarizeId || ''}:${quality.speakers}:${quality.requestedSpeakers}`,
            })
          }
        }
        if (state.speakerQuality) addDiarizeDetail('legacy', state.speakerQuality, null)
        if (state.speakerTracks) {
          for (const source of ['mic', 'remote']) addDiarizeDetail(source, state.speakerTracks[source]?.quality, source)
        }
      }
      // The system-audio helper dropping out mid-meeting is more than a chip: the
      // second track is gone, so the reader is told in words.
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
            remote.status === 'unavailable'
              ? t('remoteAudioMissing')
              : t('remoteAudioFailed', { reason: remote.reason || 'unknown' }),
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
      // Event notices are scoped by their meeting; the minutes failure belongs to
      // the minutes tab, which is where it can be acted on.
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
        reportBlocked,
        pushEvent,
      }
    }

    // ── page ──
    /** The meeting panel: layout and wiring, everything else lives in a hook or a view. */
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
        reportBlocked,
        pushEvent,
      } = session
      // Notes and questions belong to the meeting on screen: the saved one when
      // viewing history, otherwise the live/current meeting.
      const notesMeetingId = book.viewing ? book.viewing.id : null
      const meetingNotes = book.viewing ? (book.viewing.notes ?? '') : (state.notes ?? '')
      const meetingQa = book.viewing ? (book.viewing.qa ?? []) : (state.qa ?? [])
      const saveNotes = async text => {
        const result = await postJson('/notes', notesMeetingId ? { id: notesMeetingId, text } : { text })
        return result.ok
      }
      const askAi = async question => {
        await postJson('/ask', notesMeetingId ? { id: notesMeetingId, question } : { question })
      }
      const listRef = React.useRef(null)
      /** The masthead's Settings button, focused again when the dialog closes. */
      const settingsButtonRef = React.useRef(null)
      /** Whether the reader sits at the tail of the transcript; new text follows only then. */
      const pinnedRef = React.useRef(true)
      /** The library row whose export menu is open; one at a time. */
      const [exportMenuId, setExportMenuId] = React.useState(null)

      // The one stylesheet: the recording pulse, focus rings and hover tints.
      // Injected once and removed again when the page goes away, so an HMR
      // re-evaluation never stacks copies. A page that finds a sheet already
      // present does not own it and must not remove it on unmount.
      React.useEffect(() => {
        if (typeof document === 'undefined' || !document.head) return undefined
        if (document.getElementById(design.PULSE_ID)) return undefined
        const style = document.createElement('style')
        style.id = design.PULSE_ID
        style.textContent = design.CSS
        document.head.appendChild(style)
        return () => {
          if (style.parentNode) style.parentNode.removeChild(style)
        }
      }, [])

      /** Track whether the reader is at the tail of the transcript. */
      const onListScroll = event => {
        const node = event.currentTarget
        pinnedRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48
      }
      // Follow new captions only while the reader is at the tail (within 48 px)
      // and never during a search. Entering the tab or switching meetings
      // re-anchors at the tail, so a reader who scrolled up is not pulled back.
      const meetingKey = book.viewing ? book.viewing.id : state.dir
      const lastAnchor = React.useRef({ tab, meetingKey })
      React.useEffect(() => {
        const node = listRef.current
        if (!node || tab !== 'transcript') return
        if (lastAnchor.current.tab !== tab || lastAnchor.current.meetingKey !== meetingKey) {
          lastAnchor.current = { tab, meetingKey }
          pinnedRef.current = true
        }
        if (view.query || !pinnedRef.current) return
        node.scrollTop = node.scrollHeight
      }, [captions.length, tab, meetingKey])

      // Opening the editor scrolls it into view (it sits under its row, which may
      // be low in the pane); the page root is what it must stay inside.
      const editingId = editor.item ? editor.item.id : null
      React.useEffect(() => {
        if (!editingId || typeof document === 'undefined') return
        const node = document.getElementById(EDITOR_ID)
        if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView(scrollOptions('nearest'))
      }, [editingId])

      /**
       * Close the settings dialog. A field that saves on blur (the prompts, the
       * server URL and model) would lose its last edit here — the dialog
       * unmounts inside this handler, so the blur never fires — so the focused
       * control is blurred first, which flushes its save; then focus goes back
       * to the Settings button.
       */
      const closeSettings = () => {
        const active = typeof document !== 'undefined' ? document.activeElement : null
        if (active && typeof active.blur === 'function') active.blur()
        panel.setShowSettings(false)
        const button = settingsButtonRef.current
        if (button && typeof button.focus === 'function') button.focus()
      }
      const openSettings = settingsTab => {
        // Every tab is reachable directly; an unknown id (or none) lands on general.
        if (settingsTab && !SETTINGS_TABS.includes(settingsTab)) settingsTab = 'general'
        if (settingsTab) panel.setSettingsTab(settingsTab)
        panel.setShowSettings(true)
      }

      // The action bar exists only when it has an object: a meeting to act on, or
      // a library list to manage. The masthead already carries the start button.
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
        // `tracks` is what the engine actually received from this page: if the
        // helper became ready only after capture began, the meeting is still
        // microphone-only and must not claim two tracks.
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
              t('remoteAudioFallback'),
            ),
          )
        }
      }
      const actions =
        tab === 'transcript' || tab === 'minutes'
          ? h(MeetingActions, {
              t,
              tab,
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
              onDiarize: speakers.diarizeNow,
              onMatchVoiceprints: speakers.matchVoiceprints,
              onAskDeleteDiarization: () => speakers.setConfirmDiarizeDelete(true),
              onRefine: jobs.refineNow,
              onRecut: jobs.recutNow,
              recutting: jobs.recutting,
              onStartRetranslate: jobs.startRetranslate,
              onCopyTranscript: view.copyTranscript,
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
      // A saved meeting that is still loading shows the loading line in place of its tab.
      const viewingLoading = Boolean(book.viewing && book.viewing.loading)

      const content = [
        h(MeetingMasthead, {
          t,
          tab: split && tab === 'minutes' ? 'transcript' : tab,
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
        // Second row: the object this tab works on, its actions, and the search.
        rowVisible && !viewingLoading ? h(MeetingActionBar, { context, actions, search }) : null,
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
                  'div',
                  { style: { display: 'flex', flex: 1, minHeight: 0, minWidth: 0 } },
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
                  h('div', { style: { width: 1, flex: '0 0 1px', background: T.border1 } }),
                  h(MeetingRightPane, {
                    t,
                    minutesProps: {
                      t,
                      minutes: minutes.minutes,
                      audit: book.viewing ? book.viewing.audit : minutes.audit,
                      viewing: book.viewing,
                      onJump: view.jump,
                      onCopy: text => void writeClipboard(text),
                      busy: minutes.busy,
                      onGenerate: () => void minutes.requestMinutes(),
                    },
                    notesProps: {
                      t,
                      meetingKey,
                      meetingId: notesMeetingId,
                      notes: meetingNotes,
                      qa: meetingQa,
                      onSaveNotes: saveNotes,
                      onAsk: askAi,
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
        h(PageFooter, { t, state, settings: config.settings }),
      ]

      return h(
        'div',
        {
          className: design.PAGE_CLASS,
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
              lookupSpeakerName,
              speakerCountText,
              onMergeSpeaker: speakers.mergeSpeaker,
              onRememberVoice: speakers.rememberVoiceprint,
              voiceprintProfiles: speakers.voiceprintProfiles,
              modelInstalled,
              recognitionTest,
              onTestRecognition: (baseUrl, model) => void recognitionTest.run(baseUrl, model),
            })
          : null,
        h(SpeakerMenu, {
          t,
          menu: speakers.speakerMenu,
          speakerIds,
          lookupSpeakerName,
          onClose: () => speakers.setSpeakerMenu(null),
          onAssign: speakers.assignSpeaker,
          onMerge: speakers.mergeSpeaker,
          onRename: speakers.startRename,
        }),
      )
    }

    // ── wiring ──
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
