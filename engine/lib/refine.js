/**
 * The post-meeting refinement pass: a second recognition of every caption
 * through the configured engine, carrying the meeting's context as a prompt.
 *
 * The live pass transcribes a few seconds at a time with no memory of what came
 * before; a second look at the same span with the names, terms and the previous
 * line in the prompt corrects most of what that loses. Every caption is asked
 * for on its own, so the result lines up with the original one to one and the
 * ratio gate in `assignRefined` still catches a wrong answer.
 *
 * The original SenseVoice `text` is never replaced: the result lands as
 * `refined`, exactly as the Whisper pass used to do, and the reader chooses.
 */
import { isMeaningfulText } from './text-filter.js'
import { recognitionStatus } from './recognition.js'
import { normalizeSource } from './tracks.js'
import { CJK_WORD, CJK_WORD_SOURCE } from '../../lib/cjk.js'

/** Audio kept on each side of a caption so its edges are not cut mid-word. */
const PAD_SECONDS = 0.2
const RATE = 16000

/** Whether a refinement pass can run at all: a ready HTTP engine. */
export function refineAvailable({ models, settings }) {
  const status = recognitionStatus({ models, settings })
  return status.ready && status.engine === 'openai-http'
}

/** Whisper separates CJK words with spaces; the reader wants them closed up. */
const CJK_SPACING = new RegExp(`(?<=[${CJK_WORD_SOURCE}])\\s+(?=[${CJK_WORD_SOURCE}])`, 'g')

/**
 * Subtitle corpora the models memorised, so a second pass "reads" adverts,
 * channel plugs and thank-you cards on silence or music. Anything matching
 * these is discarded.
 */
const BOILERPLATE = [
  /优优独播剧场/i,
  /独播剧场/,
  /字幕由/,
  /字幕组/,
  /本视频/,
  /请不吝点赞/,
  /点赞.{0,4}订阅/,
  /订阅.{0,4}转发/,
  /打赏/,
  /谢谢观看/,
  /感谢观看/,
  /关注.{0,6}(公众号|频道)/,
  /微信公众号/,
  /哔哩哔哩/,
  /bilibili/i,
  /优酷|腾讯视频|爱奇艺|芒果TV/,
  /ご視聴ありがとうございました/,
  /チャンネル登録/,
  /高評価/,
  /^\s*[[(（]?\s*(音乐|音楽|掌声|applause|music|silence)\s*[\])）]?\s*$/i,
]

/** True when a refined line looks like inserted boilerplate rather than speech. */
export function isHallucination(text) {
  const value = String(text ?? '').trim()
  if (value === '') return true
  if (BOILERPLATE.some(pattern => pattern.test(value))) return true
  // A bare URL or a line of punctuation is never meeting speech.
  if (/^https?:\/\//i.test(value)) return true
  if (!/[\p{L}\p{N}]/u.test(value)) return true
  return false
}

/** Some servers write half-width punctuation for CJK; restore the full-width forms. */
function normalizeCjk(text) {
  if (!CJK_WORD.test(text)) return text
  return text
    .replace(/,/g, '，')
    .replace(/;/g, '；')
    .replace(/:/g, '：')
    .replace(/\?/g, '？')
    .replace(/!/g, '！')
    .replace(CJK_SPACING, '')
}

/**
 * Recognise every caption's span again, in order, with the previous line as
 * context. Progress is the fraction of captions done.
 *
 * @param {{recognizer: {transcribe: Function}, samples: Float32Array,
 *          captions: Array<{t0: number, t1: number, text: string, lang?: string}>,
 *          source?: string|null, onProgress?: (fraction: number) => void}} options
 * @returns {Promise<Array<{t0: number, t1: number, text: string, source?: string|null}>>}
 */
export async function refineCaptions({ recognizer, samples, captions, source = null, onProgress = () => {} }) {
  const out = []
  let previous = ''
  for (const [index, caption] of captions.entries()) {
    const from = Math.max(0, Math.round((caption.t0 - PAD_SECONDS) * RATE))
    const to = Math.min(samples.length, Math.round((caption.t1 + PAD_SECONDS) * RATE))
    if (to - from >= RATE / 10) {
      const lang = caption.lang && caption.lang !== 'auto' ? caption.lang : 'auto'
      const context = previous ? `上一句：${previous}` : ''
      const result = await recognizer.transcribe(samples.subarray(from, to), lang, context)
      const text = normalizeCjk(
        String(result?.text ?? '')
          .replace(/\s+/g, ' ')
          .trim(),
      )
      if (isMeaningfulText(text) && !isHallucination(text)) {
        out.push({ t0: caption.t0, t1: caption.t1, text, ...(source ? { source } : {}) })
        previous = text
      } else {
        previous = caption.text
      }
    }
    onProgress((index + 1) / captions.length)
  }
  return out
}

/**
 * Attach refined text to captions as `refined`, never replacing the original
 * `text`: the original stays the source of truth and the reader chooses when to
 * look at the refined version.
 *
 * A candidate is dropped when it is empty or wildly longer/shorter than the
 * original line (a typical hallucination).
 *
 * @param {Array<object>} captions
 * @param {Array<{t0: number, t1: number, text: string, source?: string|null}>} segments
 * @returns {{changed: number}}
 */
export function assignRefined(captions, segments) {
  const buckets = new Map()
  for (const segment of segments) {
    const source = normalizeSource(segment.source)
    let target = null
    let best = 0
    for (const caption of captions) {
      // A refined line must come from the same recording it is attached to.
      // Legacy flows have no source on either side (null === null).
      if (normalizeSource(caption.source) !== source) continue
      const overlap = Math.min(segment.t1, caption.t1) - Math.max(segment.t0, caption.t0)
      if (overlap > best) {
        best = overlap
        target = caption
      }
    }
    if (!target || best <= 0) continue
    const list = buckets.get(target.id) ?? []
    list.push(segment.text)
    buckets.set(target.id, list)
  }

  let changed = 0
  for (const caption of captions) {
    const texts = buckets.get(caption.id)
    if (!texts || texts.length === 0) continue
    const merged = texts.join('').trim()
    if (!isMeaningfulText(merged) || isHallucination(merged)) continue
    const ratio = merged.length / Math.max(1, String(caption.text ?? '').length)
    if (ratio > 3 || ratio < 0.25) continue
    if (merged === caption.text) continue
    caption.refined = merged
    changed++
  }
  return { changed }
}
