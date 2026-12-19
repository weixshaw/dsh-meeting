/**
 * Offline check: feed a WAV through the same VAD + recogniser path as the live engine.
 *
 *   node test-wav.js <wav> <models-dir> [language] [engine]
 *
 * `engine` is `sensevoice` (default) or `openai-http`; the latter reads the
 * server from the environment the way the settings would:
 *
 *   ASR_BASE_URL=http://127.0.0.1:8000 ASR_MODEL=Qwen3-ASR-1.7B-8bit \
 *     node test-wav.js sp16k.wav <models-dir> auto openai-http
 */
import { createRecognizerFor, createSegmenter } from './lib/asr.js'
import { readWav } from './lib/wav.js'

const [, , wavPath, models, language = 'auto', engine = 'sensevoice'] = process.argv
if (!wavPath || !models) {
  console.error('usage: node test-wav.js <wav> <models-dir> [language] [engine]')
  process.exit(2)
}
const { samples, sampleRate } = readWav(wavPath)
if (sampleRate !== 16000) throw new Error(`expected 16 kHz wav, got ${sampleRate}`)

const segmenter = createSegmenter({ models })
const recognizer = createRecognizerFor(engine, {
  models,
  language,
  baseUrl: process.env.ASR_BASE_URL,
  model: process.env.ASR_MODEL || '',
  timeoutMs: Number(process.env.ASR_TIMEOUT_MS || 60_000),
})
const started = performance.now()
const captions = []

// The VAD is synchronous and the recogniser may not be, so every segment is
// collected first and recognised in order, exactly as the live queue does.
const segments = []
const chunk = 1600 // 100 ms
for (let i = 0; i < samples.length; i += chunk) {
  for (const segment of segmenter.feed(samples.subarray(i, i + chunk))) segments.push(segment)
}
for (const segment of segmenter.flush()) segments.push(segment)

for (const segment of segments) {
  const t = performance.now()
  const result = await recognizer.transcribe(segment.samples, language)
  captions.push({ t0: segment.t0, t1: segment.t1, ...result })
  console.log(`[${fmt(segment.t0)} - ${fmt(segment.t1)}] (${Math.round(performance.now() - t)}ms) ${result.text}`)
}

function fmt(s) {
  const m = Math.floor(s / 60),
    sec = (s % 60).toFixed(1)
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(4, '0')}`
}
console.log(
  `\n${captions.length} segments, ${(samples.length / 16000).toFixed(1)}s audio, ${((performance.now() - started) / 1000).toFixed(1)}s wall (engine ${engine})`,
)
console.log('RTF', ((performance.now() - started) / 1000 / (samples.length / 16000)).toFixed(3))
