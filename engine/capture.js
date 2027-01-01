/**
 * Recording: the speech models, the per-meeting lifecycle, and the caption pipeline.
 *
 * `start`/`stop` are called from both HTTP and the `/ingest` control frames, so
 * they are written to be no-ops when they do not apply rather than to throw.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRecognizerFor, createSegmenter } from './lib/asr.js'
import { diarizationAvailable } from './lib/diarize-model.js'
import { ortInstalled, recutSupported } from './lib/ort-runtime.js'
import { captionId, normalizeLang } from './lib/caption.js'
import { missingRecognitionMessage, recognitionStatus, recognizerConfig } from './lib/recognition.js'
import { isMeaningfulText, segmentRms } from './lib/text-filter.js'
import { readNotes, readQa } from './lib/notes-qa.js'
import { isEchoDuplicate } from './lib/echo.js'
import { assignRefined, refineAvailable, refineCaptions } from './lib/refine.js'
import { readWav, WavWriter } from './lib/wav.js'
import { normalizeSource, pcm16Channels, speakerKey, TRACK_FILES, TRACK_IDS } from './lib/tracks.js'
import {
  MEETING_FILES,
  meetingAudioFile,
  meetingTrackIds,
  meetingTracks,
  readJsonl,
  readMeetingCaptions,
  writeFinalTranscript,
} from './meeting-files.js'
import { lockedMeetingLanguage } from './settings-store.js'

/** Caption times are seconds with two decimals; the page and the minutes use them as such. */
function roundToHundredths(n) {
  return Math.round(n * 100) / 100
}

/** `mm:ss.t`, for the engine log only. */
function formatTimestamp(s) {
  const m = Math.floor(s / 60)
  return `${String(m).padStart(2, '0')}:${(s - m * 60).toFixed(1).padStart(4, '0')}`
}

/**
 * Convert one binary ingest frame from PCM16 little-endian to float samples.
 *
 * @param {Buffer} buf
 * @returns {Float32Array}
 */
export function pcm16ToFloat(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const samples = new Float32Array(Math.floor(buf.byteLength / 2))
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768
  return samples
}

/** Mic audio is 16 kHz mono; the byte-to-second conversion lives here. */
const SAMPLE_RATE = 16000

/**
 * How long `stop` waits for queued captions before sealing the meeting anyway.
 * `caps.drainTimeoutMs` overrides it, which is how a test shortens the wait.
 */
export const DRAIN_TIMEOUT_MS = 30_000
/**
 * The audio that may wait for the recogniser at once, in seconds (about 64 KB
 * each). A microphone cannot pause: a live meeting drops its oldest waiting
 * segments beyond it, because captions minutes behind are not captions any
 * more, and the recording keeps every word for a re-cut. An import is never
 * cut short; its sender is asked to wait instead, so a file streamed faster
 * than the recogniser can transcribe cannot pile up inside the engine.
 */
export const MAX_PENDING_SECONDS = 60
/** Recogniser failures in a row after which the rest of the queue is abandoned. */
export const FAILURE_LIMIT = 3

/** The old worklet's limiter, kept for the compatibility mix written beside source tracks. */
function softLimit(value) {
  const magnitude = value < 0 ? -value : value
  if (magnitude <= 0.9) return value
  const limited = 0.9 + 0.1 * Math.tanh((magnitude - 0.9) / 0.1)
  return value < 0 ? -limited : limited
}

/**
 * Build the capture service for one runtime.
 *
 * @param {object} runtime
 */
export function createCapture(runtime) {
  const service = {}
  /** Set by the first tracked frame: independent writers, segmenters and counts. */
  let tracked = null
  let warnedTrackMismatch = false
  /**
   * The caption queue. Every segment is transcribed after the previous one has
   * been appended, so captions land in the order the VAD produced them, the
   * recogniser is never asked for two segments at once, and `state.seq` and
   * `transcript.jsonl` share one order. A recogniser slower than the audio
   * arrives would let the chain grow without end, so the audio waiting in it
   * is kept under `MAX_PENDING_SECONDS` (see `keepBounded`).
   */
  let queue = Promise.resolve()
  /** Segments queued but not yet handed to the recogniser, oldest first. */
  const waiting = new Set()
  /** Seconds of audio in `waiting`. */
  let waitingSeconds = 0
  /** The entry being transcribed, if any. */
  let active = null
  /** The meeting the queue accepts captions for; null once that meeting is sealed. */
  let accepting = null
  /** The in-flight `stop()`, so a second request joins it instead of racing. */
  let stopping = null
  /** The recogniser's configuration key; a settings change rebuilds it on the next caption. */
  let recognizerKey = ''
  /** The file an import streams from, kept for meta.json; null for a live recording. */
  let importName = null
  /** The socket an import streams from, and whether it has been asked to wait. */
  let importSocket = null
  let importPaused = false
  /** Recogniser failures in a row; a success resets it. */
  let failures = 0

  /** An import names its source file; it is written into the meeting's meta.json. */
  service.noteImport = (name, socket = null) => {
    importName = String(name).trim().slice(0, 200) || null
    importSocket = importName ? (socket ?? null) : null
  }

  /** Whether an entry may still become a caption: not given up on, and its meeting still open. */
  const isCurrent = entry => !entry.dropped && entry.dir !== null && accepting === entry.dir

  /** Forget one waiting segment; its audio stays in the recording for a re-cut. */
  function drop(entry) {
    if (!waiting.delete(entry)) return false
    waitingSeconds -= entry.seconds
    entry.dropped = true
    const { state } = runtime
    state.droppedCaptions = (state.droppedCaptions ?? 0) + 1
    return true
  }

  /** Tell an import whether to keep sending; only its own socket is asked. */
  function sendFlow(running) {
    const socket = importSocket
    if (!socket || socket.readyState !== (runtime.webSocket?.OPEN ?? 1)) return
    try {
      socket.send(JSON.stringify({ type: 'flow', running }))
    } catch {
      /* an import that went away ends on its own */
    }
  }

  /** Pause an import while more than the bound waits; let it continue once half caught up. */
  function updateFlow() {
    if (!importSocket) return
    if (!importPaused && waitingSeconds > MAX_PENDING_SECONDS) {
      importPaused = true
      sendFlow(false)
      console.log(`[engine] import asked to wait: ${Math.round(waitingSeconds)}s of audio queued for the recogniser`)
    } else if (importPaused && waitingSeconds <= MAX_PENDING_SECONDS / 2) {
      importPaused = false
      sendFlow(true)
    }
  }

  /**
   * Keep the waiting audio under the bound. A live recording cannot pause a
   * microphone, so its oldest waiting segments go; an import is asked to wait.
   */
  function keepBounded() {
    if (importSocket) return updateFlow()
    for (const entry of waiting) {
      if (waitingSeconds <= MAX_PENDING_SECONDS) break
      if (drop(entry)) {
        console.warn(`[engine] caption skipped: the recogniser is ${Math.round(waitingSeconds)}s behind`)
      }
    }
  }

  /**
   * Give up on every segment still waiting. A meeting sealed with captions
   * still queued closes the queue, so none lands in a file that has already
   * been finalized; repeated recogniser failures only clear what waits, since
   * the rest would fail one timeout at a time.
   *
   * @param {string} reason for the log
   * @param {{close?: boolean}} [options] `close` also stops accepting captions
   */
  function abandon(reason, { close = true } = {}) {
    if (close) accepting = null
    let count = 0
    for (const entry of waiting) if (drop(entry)) count++
    // Its request may still come back; `emit` checks the flag before committing.
    if (close && active && !active.dropped) {
      active.dropped = true
      runtime.state.droppedCaptions = (runtime.state.droppedCaptions ?? 0) + 1
      count++
    }
    if (count > 0) console.error(`[engine] ${count} caption(s) not transcribed: ${reason}`)
    failures = 0
  }

  /** The entry's turn: it is no longer waiting, and may have been given up on. */
  function takeTurn(entry) {
    if (waiting.delete(entry)) waitingSeconds -= entry.seconds
    updateFlow()
    return isCurrent(entry)
  }

  /** Queue one segment; captions land in the order the VAD produced them. */
  function submit(segment) {
    const entry = { segment, dir: accepting, seconds: segment.samples.length / SAMPLE_RATE }
    if (isCurrent(entry)) {
      waiting.add(entry)
      waitingSeconds += entry.seconds
      keepBounded()
    } else if (segment.samples.length > 0) {
      runtime.state.droppedCaptions = (runtime.state.droppedCaptions ?? 0) + 1
    }
    queue = queue
      .then(async () => {
        if (!takeTurn(entry)) return
        active = entry
        try {
          await service.emit(segment, entry)
          failures = 0
        } finally {
          active = null
        }
      })
      .catch(error => {
        console.error('[engine] caption failed:', error?.message ?? error)
        if (++failures >= FAILURE_LIMIT)
          abandon(`the recogniser failed ${FAILURE_LIMIT} times in a row`, { close: false })
      })
    return queue
  }
  service.submit = submit

  /** Speech models are loaded on first use so the engine can start before they exist. */
  service.ensureSpeech = () => {
    if (!runtime.segmenter) {
      runtime.segmenter = createSegmenter({ models: runtime.models, maxSegmentSeconds: runtime.segmentSeconds })
    }
    return { segmenter: runtime.segmenter, recognizer: ensureRecognizer() }
  }

  /**
   * The recogniser for the next caption: built on first use, and rebuilt when
   * the engine settings change under a live meeting. A recogniser handed in
   * from outside (a test double, another embedder) is kept as is; only one
   * this service built follows the settings.
   */
  function ensureRecognizer() {
    const config = recognizerConfig(runtime.settings)
    const key = JSON.stringify(config)
    const injected = Boolean(runtime.recognizer) && recognizerKey === ''
    if (runtime.recognizer && (injected || recognizerKey === key)) return runtime.recognizer
    const status = recognitionStatus({ models: runtime.models, settings: runtime.settings })
    if (!status.ready) throw new Error(missingRecognitionMessage(status))
    runtime.recognizer = createRecognizerFor(config.engine, {
      models: runtime.models,
      language: runtime.language,
      ...config,
    })
    recognizerKey = key
    if (config.engine === 'openai-http') {
      console.log(`[engine] recogniser: ${config.baseUrl} (model ${config.model || 'auto'})`)
    }
    return runtime.recognizer
  }

  /**
   * Begin a meeting: fresh directory, fresh segmenter and WAV writer, a reset of
   * every per-meeting field, and the two sidecars.
   *
   * A no-op while already recording; a missing speech model records the reason in
   * `state.modelError` instead of throwing, because both /start and the WS control
   * frame call this.
   */
  service.start = () => {
    const { state, settings } = runtime
    if (state.status === 'recording') return
    if (stopping) return
    // A post-meeting pass owns refinement/speaker separation; starting a recording now
    // would clear those flags while the job is still writing, so the HTTP route
    // refuses it first and this guard covers the WebSocket control frame too.
    if (runtime.refinement.isActive() || runtime.diarization.isActive() || runtime.recut.isActive()) return
    const recognition = recognitionStatus({ models: runtime.models, settings })
    if (!recognition.ready) {
      state.modelError = missingRecognitionMessage(recognition)
      return
    }
    state.modelError = null
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-')
    const dir = join(runtime.root, stamp)
    mkdirSync(dir, { recursive: true })
    state.status = 'recording'
    state.dir = dir
    // Segments queued for an earlier meeting carry its directory and are
    // skipped when their turn comes, so they can never land in this one.
    accepting = dir
    failures = 0
    state.droppedCaptions = 0
    state.startedAt = Date.now()
    state.captions = []
    state.seq = 0
    runtime.diarization.resetJob()
    state.speakerCount = 0
    state.speakerQuality = null
    state.speakerTracks = null
    state.clientStats = null
    state.diarizationRev = 0
    // A new meeting starts with blank notes and no questions.
    state.notes = ''
    state.qa = []
    state.speakerNamesRev = 0
    runtime.voiceprints?.resetLive()
    runtime.refinement.resetForNewMeeting()
    // A new recording closes the previous meeting's automatic backfill window and
    // cancels any manual retranslation still writing for that meeting.
    runtime.translate.resetForNewMeeting()
    state.receivedSamples = 0
    state.firstChunkLogged = false
    state.tracks = []
    tracked = null
    warnedTrackMismatch = false
    // Fresh segmenter per meeting: its sample counter and audio history are per-meeting,
    // otherwise caption timestamps inherit the previous meeting's audio offset.
    runtime.segmenter = null
    runtime.wavWriter = new WavWriter(join(dir, MEETING_FILES.audio))
    appendFileSync(join(dir, MEETING_FILES.transcript), '')
    // Spawn before the status broadcast so the first /state for this meeting
    // already carries remoteAudioPort for the page to connect to.
    if (process.platform === 'darwin' && runtime.sidecars.remoteAudioStatus() === 'failed') {
      // A previous helper may still be exiting after a reported failure. Start a
      // fresh one for this meeting rather than reusing the failed process.
      runtime.sidecars.ensureSystemAudio(false)
    }
    runtime.sidecars.ensureSystemAudio(settings.remoteMeeting === true)
    runtime.broadcast({ type: 'status', status: 'recording', dir })
    runtime.sidecars.ensureOverlay(true)
    console.log(`[engine] meeting started → ${dir}`)
  }

  /**
   * Close the recording: flush the last segment, seal the WAV, write meta.json and
   * open the bounded backfill window.
   */
  service.stop = () => {
    if (stopping) return stopping
    const { state } = runtime
    if (state.status !== 'recording') return Promise.resolve()
    stopping = stopRecording().finally(() => {
      stopping = null
    })
    return stopping
  }

  /**
   * The body of `stop`, run once per recording. Audio that arrives after the
   * stop request is not recorded: the flushed tail below is the meeting's last
   * audio, and the queue is drained before anything is sealed so the finalize
   * pass reads a complete transcript.
   */
  async function stopRecording() {
    const { state } = runtime
    const tail = []
    if (runtime.segmenter) for (const segment of runtime.segmenter.flush()) tail.push(segment)
    if (tracked) {
      for (const source of tracked.sources) {
        const segmenter = tracked.segmenters[source]
        if (!segmenter) continue
        for (const segment of segmenter.flush()) {
          segment.source = source
          tail.push(segment)
        }
      }
    }
    tail.sort((a, b) => a.t0 - b.t0)
    for (const segment of tail) submit(segment)
    await drainQueue()
    // Whatever still waits is given up on here, not transcribed later into a
    // meeting whose files are already being finalized.
    abandon(importName ? 'the import was sealed' : 'the meeting was sealed')
    runtime.wavWriter?.close()
    runtime.wavWriter = null
    if (tracked) {
      for (const source of tracked.sources) tracked.writers[source].close()
      writeTrackManifest(true)
    }
    tracked = null
    writeFileSync(
      join(state.dir, MEETING_FILES.meta),
      JSON.stringify(
        {
          startedAt: new Date(state.startedAt).toISOString(),
          // Audio length, not wall time: an import streams faster than real time.
          durationSeconds: state.receivedSamples
            ? state.receivedSamples / SAMPLE_RATE
            : (Date.now() - state.startedAt) / 1000,
          captions: state.captions.length,
          language: runtime.language,
          models: runtime.models,
          // Set when the audio was an uploaded file rather than a microphone.
          ...(importName ? { importedFrom: importName } : {}),
        },
        null,
        2,
      ),
    )
    if (state.startedAt) {
      const wall = (Date.now() - state.startedAt) / 1000
      const audio = (state.receivedSamples ?? 0) / SAMPLE_RATE
      const stats = state.clientStats
      const sent = stats ? Number(stats.sent).toFixed(1) : '?'
      const dropped = stats ? Number(stats.dropped).toFixed(1) : '?'
      const reconnects = stats ? stats.reconnects : '?'
      console.log(
        `[engine] received ${audio.toFixed(1)}s of audio over ${wall.toFixed(1)}s wall (client sent ${sent}s, dropped ${dropped}s, reconnects ${reconnects})`,
      )
    }
    state.status = 'idle'
    importName = null
    importSocket = null
    importPaused = false
    runtime.voiceprints?.resetLive()
    // The only window in which the host may still fill gaps on its own. It is
    // bounded, and it is not re-opened by a restart: a restored meeting has no
    // window, so opening an old one never starts spending tokens.
    runtime.translate.markStopped(state.captions.length > 0)
    runtime.broadcast({ type: 'status', status: 'idle', dir: state.dir })
    console.log(`[engine] meeting stopped (${state.captions.length} captions)`)
    runtime.sidecars.ensureOverlay(false)
    // The helper stays warm while the setting is enabled, so the next meeting
    // starts on two tracks immediately.
    if (state.captions.length > 0) {
      // The finalize pass starts 50 ms from now; claiming the refine flag here
      // closes the window in which a manual /refine could race its writer.
      runtime.refinement.reserve()
      const dir = state.dir
      const captions = state.captions.slice()
      // The final pass (refine when enabled) runs first; the automatic speaker
      // separation follows it, so the two never hold the meeting at once.
      setTimeout(() => void service.finalize(dir, captions).then(() => service.maybeAutoDiarize(dir)), 50)
    }
  }

  /**
   * Separate speakers once the meeting has stopped, when the setting asks for
   * it and the model is installed. The job reports its own progress; a skipped
   * start is a log line, not an error, because the record is complete without it.
   */
  service.maybeAutoDiarize = async dir => {
    const { settings, state } = runtime
    if (settings.autoDiarize === false) return
    if (!diarizationAvailable(runtime.models) || !ortInstalled(runtime.cacheRoot) || !recutSupported()) {
      console.log('[engine] speaker separation skipped: model not installed')
      return
    }
    if (state.dir !== dir) return
    const result = await runtime.diarization.start(dir)
    if (result && result.error) console.log(`[engine] speaker separation not started: ${result.error}`)
    else console.log(`[engine] speaker separation started → ${dir}`)
  }

  /**
   * Wait for every queued caption.
   *
   * For a live recording the wait is bounded: a server that accepts requests
   * and never answers would otherwise hold the stop for one timeout per queued
   * segment, and those captions are lost either way. An import is not sealed
   * on a clock — its sender waited for the recogniser, so what is left is
   * bounded — and the failure limit is what ends a dead server.
   */
  async function drainQueue() {
    if (importName) return queue
    let timer
    const cap = new Promise(resolve => {
      timer = setTimeout(() => {
        console.error('[engine] caption queue did not drain in time; the last captions may be missing')
        resolve()
      }, runtime.caps?.drainTimeoutMs ?? DRAIN_TIMEOUT_MS)
    })
    await Promise.race([queue, cap])
    clearTimeout(timer)
  }

  /**
   * Take back captions already committed: a microphone echo whose remote
   * original was transcribed later. The state, the transcript file and the
   * page all lose them together.
   */
  const withdrawCaptions = ids => {
    const dropIds = new Set(ids)
    const { state } = runtime
    for (let i = state.captions.length - 1; i >= 0; i--) {
      if (dropIds.has(state.captions[i].id)) state.captions.splice(i, 1)
    }
    try {
      const path = join(state.dir, MEETING_FILES.transcript)
      const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
      const kept = lines.filter(line => {
        try {
          return !dropIds.has(JSON.parse(line).id)
        } catch {
          return true
        }
      })
      writeFileSync(path, kept.length > 0 ? `${kept.join('\n')}\n` : '')
    } catch (error) {
      console.warn(`[engine] could not rewrite the transcript: ${error?.message ?? error}`)
    }
    runtime.broadcast({ type: 'caption', removed: ids })
  }

  /**
   * Transcribe one VAD segment and, if it survives the noise and level gates,
   * append it to the meeting: memory, transcript.jsonl, and the page.
   *
   * Memory keeps the newest `caps.maxCaptions` captions; every line still goes to
   * transcript.jsonl, so a long meeting stays complete on disk while the live
   * arrays stay bounded. `state.seq` is the true number of captions recorded and
   * is what `/state` reports as `countTotal`; `captions.length` is only what is
   * still in memory. Nothing re-reads the dropped tail, so a truncated caption is
   * never re-queued for translation — it is already on disk and only a manual
   * retranslation of the saved meeting will see it.
   *
   * @param {{samples: Float32Array, t0: number, t1: number}} segment
   * @param {{dir: string|null, dropped: boolean}} [entry] the queue's record of
   *   this segment; a request that comes back after its meeting was sealed, or
   *   for a meeting that has moved on, is not committed
   */
  service.emit = async (segment, entry = null) => {
    const { state, settings } = runtime
    if (!state.dir) return
    const lockedLanguage = lockedMeetingLanguage(settings)
    let recognizer
    try {
      recognizer = ensureRecognizer()
    } catch (error) {
      console.error(`[engine] caption dropped: ${error.message}`)
      return
    }
    const result = await recognizer.transcribe(segment.samples, lockedLanguage ?? runtime.language)
    if (entry && !isCurrent(entry)) return
    if (!result.text) return
    // The VAD can pass a noise burst; drop captions that carry no words or sit near silence.
    if (!isMeaningfulText(result.text)) {
      console.log(`[engine] dropped noise caption: ${JSON.stringify(result.text)}`)
      return
    }
    const rms = segmentRms(segment.samples)
    if (rms < Number(settings.minRms ?? 0.002)) {
      console.log(`[engine] dropped quiet caption (rms=${rms.toFixed(5)}): ${JSON.stringify(result.text)}`)
      return
    }
    // Two tracks capture the same room: the microphone also hears what the
    // computer plays. Keep one copy — the remote one. A microphone caption
    // that echoes an existing remote caption is dropped; a remote caption that
    // arrives after its microphone echo withdraws the echo.
    if (segment.source && tracked) {
      const bothTracks = tracked.sources.includes('mic') && tracked.sources.includes('remote')
      if (bothTracks) {
        const candidate = {
          source: segment.source,
          t0: roundToHundredths(segment.t0),
          t1: roundToHundredths(segment.t1),
          text: result.text,
        }
        if (segment.source === 'mic') {
          if (state.captions.some(caption => caption.source === 'remote' && isEchoDuplicate(caption, candidate))) {
            console.log(`[engine] dropped echo caption: ${JSON.stringify(result.text)}`)
            return
          }
        } else if (segment.source === 'remote') {
          const echoes = state.captions.filter(
            caption => caption.source === 'mic' && isEchoDuplicate(candidate, caption),
          )
          if (echoes.length > 0) {
            withdrawCaptions(echoes.map(caption => caption.id))
            console.log(`[engine] withdrew ${echoes.length} microphone echo caption(s)`)
          }
        }
      }
    }
    state.seq += 1
    const caption = {
      seq: state.seq,
      id: captionId(state.seq),
      t0: roundToHundredths(segment.t0),
      t1: roundToHundredths(segment.t1),
      text: result.text,
      lang: lockedLanguage ?? normalizeLang(result.lang) ?? runtime.language,
      at: Date.now(),
      ...(segment.source ? { source: segment.source } : {}),
    }
    state.captions.push(caption)
    if (state.captions.length > runtime.caps.maxCaptions) state.captions.shift()
    appendFileSync(join(state.dir, MEETING_FILES.transcript), JSON.stringify(caption) + '\n')
    runtime.broadcast({ type: 'caption', caption })
    runtime.voiceprints?.offerLive(caption, segment.samples)
    console.log(`[caption ${caption.id}] ${formatTimestamp(caption.t0)} ${caption.text}`)
  }

  /**
   * One interleaved frame from a source-aware recorder.
   *
   * Each channel has the same number of frames and shares the capture worklet's
   * timeline. We store each source independently and feed a separate VAD stream;
   * the compatibility mix is derived here and never used for tracked captions.
   *
   * @param {string[]} sources channel order advertised by the WebSocket URL
   * @param {Buffer} data interleaved Pcm16LE
   */
  service.ingestTracks = (sources, data) => {
    const { state } = runtime
    if (state.status !== 'recording' || !state.dir || stopping) return
    const channels = pcm16Channels(data, sources.length)
    if (!channels) {
      console.warn(`[engine] dropped a ragged tracked frame (${data.byteLength} bytes, ${sources.length} channels)`)
      return
    }
    if (!tracked) {
      tracked = { sources: sources.slice(), writers: {}, segmenters: {}, samples: {} }
      for (const source of tracked.sources) {
        tracked.writers[source] = new WavWriter(join(state.dir, TRACK_FILES[source]))
        tracked.segmenters[source] = null
        tracked.samples[source] = 0
      }
      state.tracks = tracked.sources.slice()
      // Write an initial manifest immediately: a hard crash still leaves enough
      // information to find the source recordings beside the compatibility mix.
      writeTrackManifest(false)
      console.log(`[engine] tracked capture: ${tracked.sources.join(' + ')}`)
    } else if (tracked.sources.join(',') !== sources.join(',')) {
      if (!warnedTrackMismatch) {
        warnedTrackMismatch = true
        console.warn(`[engine] ignored a tracked frame with changed channels: ${sources.join(',')}`)
      }
      return
    }

    const frames = channels[0].length
    state.receivedSamples = (state.receivedSamples ?? 0) + frames
    for (let channel = 0; channel < tracked.sources.length; channel++) {
      const source = tracked.sources[channel]
      tracked.writers[source].write(channels[channel])
      tracked.samples[source] += frames
    }

    // Compatibility output for old actions (refine, re-cut fallback, downloads).
    // `0.7` and the limiter match what the browser mixer used to send.
    if (runtime.wavWriter) {
      const micIndex = tracked.sources.indexOf('mic')
      const remoteIndex = tracked.sources.indexOf('remote')
      const mixed = new Float32Array(frames)
      for (let i = 0; i < frames; i++) {
        const remote = remoteIndex >= 0 ? channels[remoteIndex][i] * 0.7 : 0
        mixed[i] = softLimit((micIndex >= 0 ? channels[micIndex][i] : 0) + remote)
      }
      runtime.wavWriter.write(mixed)
    }

    // Each source has its own VAD clock: both start at worklet frame zero and
    // every frame carries both channels, so their timestamps share one timeline.
    for (let channel = 0; channel < tracked.sources.length; channel++) {
      const source = tracked.sources[channel]
      if (!tracked.segmenters[source]) {
        tracked.segmenters[source] = createSegmenter({
          models: runtime.models,
          maxSegmentSeconds: runtime.segmentSeconds,
        })
      }
      for (const segment of tracked.segmenters[source].feed(channels[channel])) {
        segment.source = source
        submit(segment)
      }
    }
  }

  /** Write/refresh tracks.json with the counts the engine actually received. */
  function writeTrackManifest(final) {
    const { state } = runtime
    if (!tracked || !state.dir) return
    const stats = state.clientStats ?? {}
    const remoteDropped = Math.max(0, Math.round(Number(stats.remoteDropped ?? 0) || 0))
    // An outgoing queue overflow loses whole interleaved frames, so both source
    // tracks are short by that many frames. Worklet overflow loses only remote.
    const outgoingDropped = Math.max(0, Math.round((Number(stats.dropped ?? 0) || 0) * SAMPLE_RATE))
    const manifest = {
      version: 1,
      sampleRate: SAMPLE_RATE,
      timeline: 'capture-worklet',
      tracks: TRACK_IDS.filter(source => tracked.sources.includes(source)).map(source => ({
        source,
        file: TRACK_FILES[source],
        samples: tracked.samples[source] ?? 0,
        droppedSamples: outgoingDropped + (source === 'remote' ? remoteDropped : 0),
      })),
    }
    try {
      writeFileSync(join(state.dir, MEETING_FILES.tracks), JSON.stringify(manifest, null, 2) + '\n')
    } catch (error) {
      if (final) console.error('[engine] cannot write track manifest:', error.message)
    }
  }

  /**
   * Refinement pass over one meeting, shared by the automatic final pass and
   * `/refine`: every caption is recognised again through the configured
   * engine with the meeting's prompt and the previous line as context.
   */
  service.runRefine = async (dir, captions) => {
    const { state, settings } = runtime
    const lease = runtime.meetingWork.acquire(dir, 'refine')
    if (!lease) throw new Error('meeting-busy')
    runtime.refinement.begin(dir)
    runtime.broadcast({
      type: 'status',
      status: 'idle',
      dir,
      refining: true,
      progress: runtime.refinement.view().progress,
    })
    try {
      const reportProgress = fraction => {
        const percent = Math.min(99, Math.round(fraction * 100))
        if (!runtime.refinement.setProgress(percent)) return
        runtime.broadcast({
          type: 'status',
          status: 'idle',
          dir,
          refining: true,
          progress: runtime.refinement.view().progress,
        })
      }
      const config = recognizerConfig(settings)
      const recognizer = createRecognizerFor(config.engine, {
        models: runtime.models,
        language: runtime.language,
        ...config,
        prompt: typeof settings.refinePrompt === 'string' ? settings.refinePrompt : '',
      })
      const sourceTracks = meetingTracks(dir)
      const segments = []
      if (sourceTracks.length > 0) {
        // Refine each source from its own recording. Refined segments stay
        // tagged with their source so overlapping tracks can never cross-attach.
        const share = 1 / sourceTracks.length
        for (const [index, track] of sourceTracks.entries()) {
          const own = captions.filter(caption => normalizeSource(caption.source) === track.source)
          if (own.length === 0) continue
          const { samples } = readWav(track.path)
          segments.push(
            ...(await refineCaptions({
              recognizer,
              samples,
              captions: own,
              source: track.source,
              onProgress: fraction => reportProgress(index * share + fraction * share),
            })),
          )
        }
        segments.sort((a, b) => a.t0 - b.t0)
      } else {
        // A re-cut has no audio.wav of its own; it reuses its original's recording.
        const { samples } = readWav(meetingAudioFile(dir))
        segments.push(...(await refineCaptions({ recognizer, samples, captions, onProgress: reportProgress })))
      }
      writeFileSync(
        join(dir, MEETING_FILES.whisperTranscript),
        segments.map(item => JSON.stringify(item)).join('\n') + '\n',
      )
      const merged = assignRefined(captions, segments)
      writeFinalTranscript(dir, captions)
      // The live meeting keeps its captions in memory; carry the refined text
      // over by id so the page shows it on the next poll, while the disk read
      // above keeps a long meeting's final transcript complete.
      if (dir === state.dir) {
        const refinedById = new Map(captions.filter(item => item.refined).map(item => [item.id, item.refined]))
        for (const caption of state.captions) {
          const refined = refinedById.get(caption.id)
          if (refined) caption.refined = refined
        }
      }
      console.log(`[engine] refine: ${segments.length} candidates, refined ${merged.changed} captions`)
    } catch (error) {
      console.error('[engine] refine failed:', error.message)
      runtime.refinement.fail(dir)
    } finally {
      runtime.refinement.finish()
      runtime.meetingWork.release(lease)
      runtime.broadcast({
        type: 'status',
        status: 'idle',
        dir,
        refining: false,
        skipped: runtime.refinement.view().skipped,
        speakers: state.speakerCount,
        progress: null,
      })
    }
  }

  /** Optional refinement pass, run after the meeting stops. */
  service.finalize = async (dir, captions) => {
    const { state, settings } = runtime
    const started = Date.now()
    runtime.refinement.clearSkipped()
    try {
      // Memory is capped for a long meeting; the transcript on disk is complete,
      // so the final file must be written from it rather than from the window.
      const saved = readMeetingCaptions(dir)
      const source = saved.length > 0 ? saved : captions
      const duration = source.length ? source[source.length - 1].t1 : 0
      const maxSeconds = Number(settings.refineMaxMinutes ?? 30) * 60
      if (settings.refine === false) runtime.refinement.skip({ code: 'off', dir })
      else if (!refineAvailable({ models: runtime.models, settings }))
        runtime.refinement.skip({ code: 'no-model', dir })
      else if (duration > maxSeconds) {
        runtime.refinement.skip({
          code: 'too-long',
          dir,
          minutes: Math.round(duration / 60),
          max: Number(settings.refineMaxMinutes),
        })
      }
      if (!runtime.refinement.view().skipped) {
        // runRefine writes transcript.final.jsonl itself, from the refined
        // captions, so the skip path below is the only other writer.
        await service.runRefine(dir, source)
      } else {
        writeFinalTranscript(dir, source)
        console.log(`[engine] refine skipped: ${JSON.stringify(runtime.refinement.view().skipped)}`)
      }
    } catch (error) {
      console.error('[engine] finalize failed:', error.message)
    } finally {
      runtime.refinement.release()
      runtime.broadcast({
        type: 'status',
        status: 'idle',
        dir,
        refining: false,
        skipped: runtime.refinement.view().skipped,
        speakers: state.speakerCount,
      })
      console.log(`[engine] finalized in ${((Date.now() - started) / 1000).toFixed(1)}s`)
    }
  }

  /**
   * Restore the newest meeting so the panel still shows it after a restart.
   *
   * The transcript is the source; speaker and refinement state comes from the
   * final transcript when one was written, and translations from their own file.
   */
  service.loadLatestMeeting = () => {
    const { state } = runtime
    try {
      const names = runtime.store.listDirNames()
      // A re-cut is a child of its original; an old top-level one must never be
      // restored as the current meeting.
      let index = names.length - 1
      while (index >= 0 && runtime.store.recutOf(names[index])) index--
      if (index < 0) return
      const name = names[index]
      const dir = join(runtime.root, name)
      const captions = readJsonl(join(dir, MEETING_FILES.transcript))
      if (!captions.length) return
      state.captions = captions
      state.seq = captions[captions.length - 1].seq
      state.dir = dir
      state.notes = readNotes(dir)
      state.qa = readQa(dir)
      const report = runtime.store.readSpeakerReport(dir)
      state.speakerQuality = report?.quality ?? null
      state.speakerTracks = report?.tracks ?? null
      state.tracks = meetingTrackIds(dir)
      const finals = new Map(readJsonl(join(dir, MEETING_FILES.finalTranscript)).map(item => [item.id, item]))
      const speakers = new Set()
      for (const caption of captions) {
        const final = finals.get(caption.id)
        if (!final) continue
        if (final.source) caption.source = final.source
        if (final.speaker) {
          caption.speaker = final.speaker
          speakers.add(speakerKey(caption.source, final.speaker))
        }
        if (final.refined) caption.refined = final.refined
        if (final.speakerConfidence != null) caption.speakerConfidence = final.speakerConfidence
      }
      // The raw transcript has no speaker fields; they come from the final
      // transcript merged above. Apply names only now, or every lookup sees a
      // null key and the restored meeting loses its saved labels on restart.
      runtime.diarization.applyNames(dir, captions)
      state.speakerCount = speakers.size
      runtime.translate.applyTo(dir, captions)
      console.log(`[engine] restored ${name} (${captions.length} captions)`)
    } catch {
      /* no previous meeting */
    }
  }

  return service
}
