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

/** Strip a trailing slash so `baseUrl` joins cleanly whichever way it was typed. */
const joinUrl = (baseUrl, path) => `${String(baseUrl).replace(/\/+$/, '')}${path}`

/**
 * Ask `/v1/models` which model transcribes speech, for a server with one
 * loaded. The first `audio_stt` entry wins; otherwise an id that names ASR,
 * Whisper or STT. Null when the server cannot say, so the caller reports a
 * missing `asrModel` instead of a request sent to the wrong model.
 *
 * @param {string} baseUrl
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number}} [options]
 * @returns {Promise<string|null>}
 */
export async function discoverTranscriptionModel(baseUrl, { fetchImpl = fetch, timeoutMs = 5_000 } = {}) {
  try {
    const response = await fetchImpl(joinUrl(baseUrl, '/v1/models'), { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) return null
    const json = await response.json()
    const list = Array.isArray(json?.data) ? json.data : []
    const pick =
      list.find(item => item?.model_type === 'audio_stt') ??
      list.find(item => /asr|whisper|stt|speech/i.test(String(item?.id ?? '')))
    return pick?.id ? String(pick.id) : null
  } catch {
    return null
  }
}

/**
 * Recogniser backed by an OpenAI-compatible `POST /v1/audio/transcriptions`
 * server (omlx, LM Studio, vLLM, ...), selected with `asrEngine: 'openai-http'`.
 *
 * Each VAD segment goes out as a 16 kHz WAV in one multipart request; the
 * server answers `{text, language}`. `model` may be left empty for a server
 * that lists its speech model at `/v1/models`; the answer is looked up once.
 * The interface matches the SenseVoice recogniser except that `transcribe`
 * is async, so the capture pipeline serialises its calls to keep captions in
 * segment order however long the server takes.
 *
 * @param {{baseUrl: string, model?: string, language?: string, timeoutMs?: number,
 *          fetchImpl?: typeof fetch}} options
 */
export function createHttpRecognizer({
  baseUrl,
  model = '',
  language = 'auto',
  timeoutMs = 60_000,
  fetchImpl = fetch,
}) {
  if (!/^https?:\/\//i.test(String(baseUrl ?? ''))) throw new Error(`invalid transcription server address: ${baseUrl}`)
  const endpoint = joinUrl(baseUrl, '/v1/audio/transcriptions')
  /** undefined = not looked up yet, null = the server lists none. */
  let discovered = undefined

  async function resolveModel() {
    if (model) return model
    if (discovered === undefined) discovered = await discoverTranscriptionModel(baseUrl, { fetchImpl, timeoutMs })
    if (!discovered) throw new Error(`no speech model listed by ${joinUrl(baseUrl, '/v1/models')}; set asrModel`)
    return discovered
  }

  return {
    get model() {
      return model
    },
    get endpoint() {
      return endpoint
    },
    /**
     * @param {Float32Array} samples 16 kHz mono
     * @param {string} [lang] `auto` sends no language hint
     * @returns {Promise<{text: string, lang: string|null, raw: object|null}>}
     */
    async transcribe(samples, lang = language) {
      if (!samples || samples.length === 0) return { text: '', lang: null, raw: null }
      const name = await resolveModel()
      const form = new FormData()
      form.append('file', new Blob([pcm16Wav(samples, SAMPLE_RATE)], { type: 'audio/wav' }), 'segment.wav')
      form.append('model', name)
      if (lang && lang !== 'auto') form.append('language', lang)
      form.append('response_format', 'json')
      let response
      try {
        response = await fetchImpl(endpoint, {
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
      if (!response.ok) {
        throw new Error(`transcription server answered ${response.status}: ${(await response.text()).slice(0, 200)}`)
      }
      const json = await response.json()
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
export function createRecognizerFor(engine, { models, language = 'auto', baseUrl, model = '', timeoutMs, fetchImpl }) {
  if (engine === 'openai-http') {
    return createHttpRecognizer({ baseUrl, model, language, ...(timeoutMs ? { timeoutMs } : {}), fetchImpl })
  }
  return createRecognizer({ models, language })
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
