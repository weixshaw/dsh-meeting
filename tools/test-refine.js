/**
 * Rehearse the refinement pass on a recorded meeting through the configured
 * HTTP engine, printing every caption beside its refined text.
 *
 *   ASR_BASE_URL=http://127.0.0.1:8000 ASR_MODEL=Qwen3-ASR-1.7B-8bit \
 *     node tools/test-refine.js <meeting-dir> [prompt]
 *
 * Nothing is written: the meeting is read, refined in memory and shown.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRecognizerFor } from '../engine/lib/asr.js'
import { assignRefined, refineCaptions } from '../engine/lib/refine.js'
import { readWav } from '../engine/lib/wav.js'

const [, , dir, prompt = ''] = process.argv
if (!dir) {
  console.error('usage: node test-refine.js <meeting-dir> [prompt]')
  process.exit(2)
}
const baseUrl = process.env.ASR_BASE_URL
if (!baseUrl) {
  console.error('ASR_BASE_URL is required (the transcription server root)')
  process.exit(2)
}
const { samples } = readWav(join(dir, 'audio.wav'))
const captions = readFileSync(join(dir, 'transcript.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map(line => JSON.parse(line))
console.log(
  `captions=${captions.length} audio=${(samples.length / 16000).toFixed(1)}s prompt=${JSON.stringify(prompt)}`,
)

const recognizer = createRecognizerFor('openai-http', {
  baseUrl,
  model: process.env.ASR_MODEL || '',
  prompt,
  timeoutMs: Number(process.env.ASR_TIMEOUT_MS || 60_000),
})
const started = Date.now()
const segments = await refineCaptions({
  recognizer,
  samples,
  captions,
  onProgress: fraction => process.stdout.write(`\r${Math.round(fraction * 100)}%`),
})
process.stdout.write('\n')
const { changed } = assignRefined(captions, segments)
console.log(
  `\n${segments.length} candidates, ${changed} captions refined in ${((Date.now() - started) / 1000).toFixed(1)}s\n`,
)
for (const caption of captions) {
  if (!caption.refined) continue
  console.log(`[${caption.t0.toFixed(1)}] ${caption.text}`)
  console.log(`       ↳ ${caption.refined}`)
}
