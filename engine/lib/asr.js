/**
 * Silero VAD segmentation and the recognisers behind it, shared by the live
 * engine, the re-cut worker and offline tests.
 *
 * Two recognisers implement the same `{ transcribe(samples, lang) }` shape:
 * SenseVoice through sherpa-onnx-node (synchronous, CPU) and any
 * OpenAI-compatible transcription server (asynchronous, HTTP). Callers await
 * the result, which costs a SenseVoice caller one microtask and lets either
 * engine be swapped without touching the pipeline.
 */
import { normalizeLang } from './caption.js'
import { loadPackage } from './deps.js'
import { pcm16Wav } from './wav.js'

const SAMPLE_RATE = 16000
const FRAME = 512

/** @param {{models: string, threads?: number, language?: string, maxSegmentSeconds?: number}} options */
export function createRecognizer({ models, threads = 4, language = 'auto' }) {
  const config = {
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      senseVoice: { model: `${models}/sensevoice/model.int8.onnx`, language, useInverseTextNormalization: 1 },
      tokens: `${models}/sensevoice/tokens.txt`,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
  }
  const recognizer = new (loadPackage('sherpa-onnx-node').OfflineRecognizer)(config)
  return {
    /** @param {Float32Array} samples @param {string} [lang] */
    transcribe(samples, lang = language) {
      if (lang !== config.modelConfig.senseVoice.language) {
        config.modelConfig.senseVoice.language = lang
        recognizer.setConfig(config)
      }
      const stream = recognizer.createStream()
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples })
      recognizer.decode(stream)
      const result = recognizer.getResult(stream)
      return { text: (result.text ?? '').trim(), lang: result.lang ?? null, raw: result }
    },
  }
}

/**
 * Language names and tags a transcription server may report, as the plugin's
 * bare codes. SenseVoice's wrapped tag and regional tags resolve too; a bare
 * two- or three-letter code the table does not know is passed through, since
 * it is already the shape every comparison here expects.
 */
const LANGUAGE_NAMES = Object.freeze({
  zh: 'zh',
  cmn: 'zh',
  'zh-cn': 'zh',
  chinese: 'zh',
  mandarin: 'zh',
  中文: 'zh',
  汉语: 'zh',
  en: 'en',
  english: 'en',
  ja: 'ja',
  japanese: 'ja',
  yue: 'yue',
  cantonese: 'yue',
  ko: 'ko',
  korean: 'ko',
  fr: 'fr',
  french: 'fr',
  de: 'de',
  german: 'de',
  es: 'es',
  spanish: 'es',
  pt: 'pt',
  portuguese: 'pt',
  ru: 'ru',
  russian: 'ru',
  it: 'it',
  italian: 'it',
  ar: 'ar',
  arabic: 'ar',
  hi: 'hi',
  hindi: 'hi',
  th: 'th',
  thai: 'th',
  vi: 'vi',
  vietnamese: 'vi',
})

/**
 * @param {unknown} value what the server reported, e.g. "Chinese", "zh-CN" or "<|ja|>"
 * @returns {string|null} the bare code, or null when nothing usable was reported
 */
export function mapLanguageTag(value) {
  const bare = normalizeLang(value)
  if (!bare) return null
  const lower = bare.toLowerCase()
  if (LANGUAGE_NAMES[lower]) return LANGUAGE_NAMES[lower]
  const base = lower.split(/[-_]/)[0]
  return LANGUAGE_NAMES[base] ?? (/^[a-z]{2,3}$/.test(base) ? base : null)
}

/** Normalize a service root, `/v1`, or a full endpoint; keep query parameters. */
export function recognitionEndpoints(baseUrl) {
  const input = String(baseUrl ?? '').trim()
  try {
    const url = new URL(input)
    let path = url.pathname.replace(/\/+$/, '')
    const full = /\/audio\/transcriptions$/i.test(path)
    if (full) path = path.slice(0, -'/audio/transcriptions'.length)
    else if (/\/models$/i.test(path)) path = path.slice(0, -'/models'.length)
    // The version segment is appended when absent and lower-cased when present,
    // so `/V1` and `/v1` join into the same endpoints.
    if (!full && !/\/v1$/i.test(path)) path += '/v1'
    path = path.replace(/\/v1$/i, '/v1')
    const root = url.origin + path
    return {
      base: root,
      models: root + '/models' + url.search,
      transcriptions: root + '/audio/transcriptions' + url.search,
    }
  } catch {
    const base = input.replace(/\/+$/, '')
    return { base, models: base + '/v1/models', transcriptions: base + '/v1/audio/transcriptions' }
  }
}

export function recognitionApiBase(baseUrl) {
  return recognitionEndpoints(baseUrl).base
}

/**
 * What `/v1/models` lists, with the one model that transcribes speech picked
 * out: the first `audio_stt` entry wins, otherwise an id that names ASR,
 * Whisper or STT. Never throws — a server that cannot be asked is reported
 * in the result, which is what the settings page's connection test shows.
 *
 * @param {string} baseUrl
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number}} [options]
 * @returns {Promise<{ok: boolean, error: string|null, models: {id: string, model_type: string|null}[], picked: string|null, ms: number}>}
 */
export async function listTranscriptionModels(baseUrl, { fetchImpl = fetch, timeoutMs = 5_000 } = {}) {
  const started = Date.now()
  try {
    const response = await fetchImpl(recognitionEndpoints(baseUrl).models, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok)
      return { ok: false, error: `HTTP ${response.status}`, models: [], picked: null, ms: Date.now() - started }
    const json = await response.json()
    const list = Array.isArray(json?.data) ? json.data : []
    const models = list
      .filter(item => item && typeof item === 'object' && item.id != null)
      .map(item => ({ id: String(item.id), model_type: typeof item.model_type === 'string' ? item.model_type : null }))
    const pick =
      models.find(item => item.model_type === 'audio_stt') ??
      models.find(item => /asr|whisper|stt|speech/i.test(item.id))
    return { ok: true, error: null, models, picked: pick?.id ?? null, ms: Date.now() - started }
  } catch (error) {
    const message =
      error?.name === 'TimeoutError'
        ? `no answer within ${Math.round(timeoutMs / 1000)}s`
        : (error?.message ?? String(error))
    return { ok: false, error: message, models: [], picked: null, ms: Date.now() - started }
  }
}

/**
 * The model a server with one speech model loaded transcribes with, or null
 * when it cannot say — so the caller reports a missing `asrModel` instead of
 * sending a request to the wrong model.
 *
 * @param {string} baseUrl
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number}} [options]
 * @returns {Promise<string|null>}
 */
export async function discoverTranscriptionModel(baseUrl, options = {}) {
  return (await listTranscriptionModels(baseUrl, options)).picked
}

/** Listing `/v1/models` is a small request; it never gets the whole transcription budget. */
const DISCOVERY_TIMEOUT_MS = 5_000
/** How long a failed lookup is remembered before the server is asked again. */
const DISCOVERY_RETRY_MS = 10_000
/** Statuses that mean "ask again", not "this request is wrong". */
const TRANSIENT_STATUS = [502, 503, 504]
/** The pause before that one repeat. */
const TRANSIENT_RETRY_MS = 500

/** Requests the HTTP recogniser may be asked for at once; see `createHttpRecognizer`. */
export const HTTP_CONCURRENCY = 4

/**
 * Recogniser backed by an OpenAI-compatible `POST /v1/audio/transcriptions`
 * server (omlx, LM Studio, vLLM, ...), selected with `asrEngine: 'openai-http'`.
 *
 * Each VAD segment goes out as a 16 kHz WAV in one multipart request; the
 * server answers `{text, language}`. `model` may be left empty for a server
 * that lists its speech model at `/v1/models`; a successful lookup is
 * remembered for the recogniser's life, a failed one is tried again later.
 * The interface matches the SenseVoice recogniser except that `transcribe`
 * is async. The capture pipeline keeps captions in segment order when it
 * commits them, whatever order the server answers in, and asks this
 * recogniser for up to `concurrency` segments at once during an import: an
 * OpenAI-compatible server batches, and a small one that serves one request
 * at a time only queues the rest, well inside the minute a request may take.
 *
 * @param {{baseUrl: string, model?: string, language?: string, timeoutMs?: number,
 *          prompt?: string, fetchImpl?: typeof fetch, discoveryRetryMs?: number,
 *          transientRetryMs?: number}} options
 */
export function createHttpRecognizer({
  baseUrl,
  model = '',
  language = 'auto',
  timeoutMs = 60_000,
  prompt = '',
  fetchImpl = fetch,
  discoveryRetryMs = DISCOVERY_RETRY_MS,
  transientRetryMs = TRANSIENT_RETRY_MS,
}) {
  if (!/^https?:\/\//i.test(String(baseUrl ?? ''))) throw new Error(`invalid transcription server address: ${baseUrl}`)
  const endpoints = recognitionEndpoints(baseUrl)
  const endpoint = endpoints.transcriptions
  /** The model the server listed, once it has; `undefined` until then. */
  let discovered = undefined
  /** The lookup in flight, shared by every caller of the moment. */
  let lookup = null
  /** A failed lookup is not repeated before this instant. */
  let retryAt = 0
  /** Why the last lookup failed, handed to callers inside the retry window. */
  let lastFailure = null

  /**
   * The model to send. Only a successful lookup is remembered: a server that
   * is still starting, or lists its speech model only once it has loaded, is
   * asked again on a later caption instead of failing every one of them until
   * the engine restarts. The repeat is spaced, so a server that stays silent
   * costs one short request per window rather than one per segment.
   */
  async function resolveModel() {
    if (model) return model
    if (discovered) return discovered
    if (!lookup) {
      if (Date.now() < retryAt) throw lastFailure
      lookup = listTranscriptionModels(baseUrl, {
        fetchImpl,
        timeoutMs: Math.min(timeoutMs, DISCOVERY_TIMEOUT_MS),
      }).then(listing => {
        lookup = null
        if (listing.picked) {
          discovered = listing.picked
          return discovered
        }
        retryAt = Date.now() + discoveryRetryMs
        lastFailure = new Error(
          listing.ok
            ? `no speech model listed by ${recognitionApiBase(baseUrl)}/models; set asrModel`
            : `cannot read the model list at ${endpoints.models}: ${listing.error}`,
        )
        throw lastFailure
      })
    }
    return lookup
  }

  return {
    get model() {
      return model
    },
    get endpoint() {
      return endpoint
    },
    /** The capture queue may ask for this many segments at once during an import. */
    concurrency: HTTP_CONCURRENCY,
    /**
     * @param {Float32Array} samples 16 kHz mono
     * @param {string} [lang] `auto` sends no language hint
     * @returns {Promise<{text: string, lang: string|null, raw: object|null}>}
     */
    async transcribe(samples, lang = language, context = '') {
      if (!samples || samples.length === 0) return { text: '', lang: null, raw: null }
      const name = await resolveModel()
      const form = new FormData()
      form.append('file', new Blob([pcm16Wav(samples, SAMPLE_RATE)], { type: 'audio/wav' }), 'segment.wav')
      form.append('model', name)
      if (lang && lang !== 'auto') form.append('language', lang)
      // The prompt is the meeting's standing context (names, terms, style);
      // `context` is what the caller knows about this segment alone, such as
      // the previous line. Both go in the one field the API offers.
      const hint = [prompt.trim(), context.trim()].filter(Boolean).join('\n')
      if (hint) form.append('prompt', hint)
      form.append('response_format', 'json')
      const post = async () => {
        try {
          return await fetchImpl(endpoint, {
            method: 'POST',
            body: form,
            signal: AbortSignal.timeout(timeoutMs),
          })
        } catch (error) {
          const reason =
            error?.name === 'TimeoutError'
              ? `no answer within ${Math.round(timeoutMs / 1000)}s`
              : (error?.message ?? String(error))
          throw new Error(`transcription server unreachable at ${endpoint}: ${reason}`, { cause: error })
        }
      }
      let response = await post()
      // "Not now": an overloaded gateway, or a server that answers 503 while it
      // loads the model, is asked once more right away. Anything else — a 4xx,
      // a 500, a timeout — is the server's verdict on this request and is
      // reported as it is.
      if (TRANSIENT_STATUS.includes(response.status)) {
        await new Promise(resolve => setTimeout(resolve, transientRetryMs))
        response = await post()
      }
      if (!response.ok) {
        throw new Error(`transcription server answered ${response.status}: ${(await response.text()).slice(0, 200)}`)
      }
      // A proxy or a loading page answers 200 with HTML; a bare JSON parse error
      // would say "Unexpected token <" and nothing about where it came from.
      const text = await response.text()
      let json
      try {
        json = JSON.parse(text)
      } catch {
        throw new Error(`transcription server answered ${response.status} with non-JSON: ${text.slice(0, 200)}`)
      }
      return { text: String(json?.text ?? '').trim(), lang: mapLanguageTag(json?.language), raw: json }
    },
  }
}

/**
 * The recogniser for the configured engine. `models` is always needed: both
 * engines segment with the Silero VAD under it. The HTTP engine additionally
 * takes the server settings.
 *
 * @param {'sensevoice'|'openai-http'} engine
 * @param {{models: string, language?: string, baseUrl?: string, model?: string,
 *          timeoutMs?: number, fetchImpl?: typeof fetch}} options
 */
export function createRecognizerFor(
  engine,
  { models, language = 'auto', baseUrl, model = '', timeoutMs, prompt = '', fetchImpl, threads },
) {
  if (engine === 'openai-http') {
    return createHttpRecognizer({ baseUrl, model, language, prompt, ...(timeoutMs ? { timeoutMs } : {}), fetchImpl })
  }
  return createRecognizer({ models, language, ...(threads ? { threads } : {}) })
}

/** Reported once if the installed sherpa build does not expose the segment origin. */
let warnedMissingOrigin = false

/**
 * Timestamp a segment from its own position in the stream.
 *
 * A closed segment carries the absolute sample index its audio begins at, and
 * its samples begin exactly there. Deriving the time from how much audio has
 * been fed instead is wrong in two different ways at once, because the detector
 * emits a segment later than the audio it holds: a segment closed by silence is
 * only released once `minSilenceDuration` more audio has passed, while one
 * closed by the duration cap is released immediately. Measured on this build,
 * those two cases drift by different amounts (0.45 s and 0.10 s), so no fixed
 * correction covers both — anchoring on the segment's own origin does, whatever
 * the detector's thresholds are set to.
 *
 * The origin is trusted only when it is a position the stream can actually have
 * reached. A binding that reports a placeholder would otherwise stamp every
 * caption at the same instant, which is worse than the drift being replaced.
 *
 * The origin only has to be a position inside the stream, not one with room for
 * the whole segment: the flush pads the last frame with zeros, so a segment that
 * closes mid-speech is handed samples past the end of the recording. Those are
 * dropped rather than allowed to stamp a window that holds no audio.
 *
 * @param {{start?: number, samples: Float32Array}} segment
 * @param {number} fed samples accepted so far
 * @param {number} previousEnd end of the last segment handed out
 * @returns {{samples: Float32Array, t0: number, t1: number}}
 */
function stampSegment(segment, fed, previousEnd) {
  const samples = segment.samples
  const origin = Number(segment.start)
  const plausible = Number.isFinite(origin) && origin >= previousEnd && origin <= fed
  let from
  let kept = samples
  if (plausible) {
    from = origin
    const real = Math.max(0, Math.min(samples.length, fed - origin))
    if (real < samples.length) kept = samples.subarray(0, real)
  } else {
    // Without a usable origin the only anchor left is the end of the stream,
    // which leaves every silence-closed caption late by that wait. Stay usable,
    // but make the degradation visible instead of silently drifting the timeline.
    if (!warnedMissingOrigin) {
      warnedMissingOrigin = true
      console.warn(
        '[asr] speech segment origin is missing or implausible; caption times will drift late by the VAD silence tail',
      )
    }
    from = Math.max(0, fed - samples.length)
  }
  const t0 = from / SAMPLE_RATE
  return { samples: kept, t0, t1: (from + kept.length) / SAMPLE_RATE }
}

/**
 * Feed arbitrary PCM chunks; emit closed speech segments.
 * @param {{models: string, maxSegmentSeconds?: number, minSilenceSeconds?: number, threshold?: number}} options
 */
export function createSegmenter({ models, maxSegmentSeconds = 12, minSilenceSeconds = 0.45, threshold = 0.5 }) {
  const vad = new (loadPackage('sherpa-onnx-node').Vad)(
    {
      sileroVad: {
        model: `${models}/vad/silero_vad.onnx`,
        threshold,
        minSilenceDuration: minSilenceSeconds,
        minSpeechDuration: 0.25,
        maxSpeechDuration: maxSegmentSeconds,
        windowSize: FRAME,
      },
      sampleRate: SAMPLE_RATE,
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
    },
    maxSegmentSeconds + minSilenceSeconds + 2,
  )

  let fed = 0
  let emitted = 0
  let pending = new Float32Array(0)

  /** Hand out the front segment, remembering where it ended. */
  function take() {
    const segment = stampSegment(vad.front(false), fed, emitted)
    emitted = Math.round(segment.t1 * SAMPLE_RATE)
    vad.pop()
    return segment
  }

  /** @param {Float32Array} chunk @returns {{samples: Float32Array, t0: number, t1: number}[]} */
  function feed(chunk) {
    const merged = new Float32Array(pending.length + chunk.length)
    merged.set(pending)
    merged.set(chunk, pending.length)
    const out = []
    let offset = 0
    for (; offset + FRAME <= merged.length; offset += FRAME) {
      vad.acceptWaveform(merged.subarray(offset, offset + FRAME))
      fed += FRAME
      while (!vad.isEmpty()) out.push(take())
    }
    pending = merged.slice(offset)
    return out
  }

  /** Flush the tail at end of stream. */
  function flush() {
    if (pending.length) {
      const chunk = pending
      pending = new Float32Array(0)
      const padded = new Float32Array(FRAME)
      padded.set(chunk)
      vad.acceptWaveform(padded)
      // The detector needs whole frames, but the zeros added to fill this one are
      // not audio: they must not advance the stream clock, or every timestamp
      // derived from `seconds` overruns the recording by up to one frame.
      fed += chunk.length
    }
    vad.flush()
    const out = []
    while (!vad.isEmpty()) out.push(take())
    return out
  }

  return {
    feed,
    flush,
    get seconds() {
      return fed / SAMPLE_RATE
    },
  }
}

export { SAMPLE_RATE }
