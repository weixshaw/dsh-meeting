/**
 * Whether the Silero VAD file is in place.
 *
 * Every recognition engine segments with it, so this is the one model an
 * OpenAI-compatible transcription server cannot supply. It lives apart from
 * `models.js` so the recogniser seam can ask without importing the download
 * machinery (and its native runtime ordering) into a worker that only needs
 * the answer.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** @param {string} models */
export function vadAvailable(models) {
  return existsSync(join(models, 'vad', 'silero_vad.onnx'))
}
