/** Model files: availability checks and downloads that go through the system proxy. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { downloadFile, downloadProblem } from './download.js'
import { diarizationAvailable, PRECISE_DIARIZATION_FILES } from './diarize-model.js'
import { installOrt } from './ort-runtime.js'
import { vadAvailable } from './vad-availability.js'

/**
 * The one place the download locations live.
 *
 * @type {{senseVoice: string, vad: string, diarization: Record<string, {url: string, sha256: string}>,
 *         segmentation: string,
 *         onnxRuntime: {version: string, node: string, common: string}}}
 */
const URLS = JSON.parse(readFileSync(new URL('./model-urls.json', import.meta.url), 'utf8'))
// pyannote segmentation-3.0, exported to ONNX by the sherpa-onnx project. The
// model file itself records csukuangfj/pyannote-models as its origin, but that
// repository only holds the PyTorch weights; the .onnx lives in this export.
const SENSE_VOICE = URLS.senseVoice
const VAD = URLS.vad
const DIARIZATION = URLS.diarization
const SEGMENTATION = URLS.segmentation

/** @param {string} models */
export function modelStatus(models) {
  const core =
    existsSync(join(models, 'sensevoice', 'model.int8.onnx')) &&
    existsSync(join(models, 'sensevoice', 'tokens.txt')) &&
    vadAvailable(models)
  const diarization = diarizationAvailable(models)
  const segmentation = existsSync(join(models, 'segmentation', 'model.onnx'))
  return { core, diarization, segmentation }
}

/**
 * @param {{models: string, cacheRoot: string,
 *          want: {core?: boolean, vad?: boolean, diarization?: boolean, segmentation?: boolean},
 *          onProgress?: (progress: {label: string, received: number, total: number}) => void}} options
 */
export async function downloadModels({ models, cacheRoot, want, onProgress = () => {} }) {
  const files = []

  if (want.core) {
    files.push([`${SENSE_VOICE}/model.int8.onnx`, join(models, 'sensevoice', 'model.int8.onnx')])
    files.push([`${SENSE_VOICE}/tokens.txt`, join(models, 'sensevoice', 'tokens.txt')])
  }
  // The HTTP engine still segments with the Silero VAD; `core` would also fetch
  // the SenseVoice model it never loads, so it asks for the VAD alone.
  if (want.core || want.vad) {
    files.push([VAD, join(models, 'vad', 'silero_vad.onnx')])
  }
  if (want.diarization) {
    for (const [key, relative] of Object.entries(PRECISE_DIARIZATION_FILES)) {
      const source = DIARIZATION[key]
      files.push([source.url, join(models, relative), source.sha256])
    }
  }
  if (want.segmentation) {
    files.push([SEGMENTATION, join(models, 'segmentation', 'model.onnx')])
  }

  for (const [url, target, sha256] of files) {
    // A file already in place is skipped only when it passes the same content
    // check as a new download. Pinned model files must match their SHA-256, so
    // a truncated or replaced cache entry is repaired rather than trusted.
    const name = target.split(/[\\/]/).pop()
    if (existsSync(target) && !downloadProblem(target, name, sha256)) continue
    await downloadFile(url, target, onProgress, sha256)
  }

  // The accuracy-first speaker pipeline and the re-cut both need the generic
  // ONNX runtime, which is not an install-time dependency. Install it with
  // either optional feature; sharing the cache means it downloads only once.
  if (want.diarization || want.segmentation) await installOrt({ cacheRoot, onProgress })

  return modelStatus(models)
}
