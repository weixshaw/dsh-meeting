/**
 * Which recogniser the engine is pointed at, and whether it can run now.
 *
 * `modelStatus().core` stays a report about the SenseVoice files, because the
 * Models tab shows those downloads. This is the engine-aware answer the start
 * gate, `/state` and the download plan need instead.
 */
import { modelStatus } from './models.js'
import { vadAvailable } from './vad-availability.js'

/**
 * @param {{models: string, settings: {asrEngine?: unknown, asrBaseUrl?: unknown, asrModel?: unknown}}} options
 * @returns {{engine: 'sensevoice'|'openai-http', ready: boolean,
 *           reason: 'no-model'|'no-vad'|'no-url'|null, baseUrl: string, model: string}}
 */
export function recognitionStatus({ models, settings }) {
  const engine = settings?.asrEngine === 'openai-http' ? 'openai-http' : 'sensevoice'
  const baseUrl = typeof settings?.asrBaseUrl === 'string' ? settings.asrBaseUrl : ''
  const model = typeof settings?.asrModel === 'string' ? settings.asrModel : ''
  if (engine === 'sensevoice') {
    const ready = modelStatus(models).core
    return { engine, ready, reason: ready ? null : 'no-model', baseUrl: '', model: '' }
  }
  let reason = null
  if (!/^https?:\/\//i.test(baseUrl)) reason = 'no-url'
  else if (!vadAvailable(models)) reason = 'no-vad'
  return { engine, ready: reason === null, reason, baseUrl, model }
}

/** The message `modelError` carries when the configured engine cannot start. */
export function missingRecognitionMessage(status) {
  if (status.reason === 'no-url') return '语音识别服务地址为空'
  if (status.reason === 'no-vad') return '缺少语音分段模型'
  return '缺少语音识别模型'
}

/**
 * The recogniser configuration a live capture or a re-cut worker is built
 * from, snapshotted from the settings at that moment.
 *
 * @param {{asrEngine?: unknown, asrBaseUrl?: unknown, asrModel?: unknown, asrTimeoutSeconds?: unknown}} settings
 */
export function recognizerConfig(settings) {
  return {
    engine: settings?.asrEngine === 'openai-http' ? 'openai-http' : 'sensevoice',
    baseUrl: typeof settings?.asrBaseUrl === 'string' ? settings.asrBaseUrl : '',
    model: typeof settings?.asrModel === 'string' ? settings.asrModel : '',
    timeoutMs: Math.max(5, Math.trunc(Number(settings?.asrTimeoutSeconds) || 60)) * 1000,
    // Only the local engine is CPU-bound; the HTTP engine ignores it.
    threads: Math.max(1, Math.min(32, Math.trunc(Number(settings?.threads) || 14))),
  }
}
