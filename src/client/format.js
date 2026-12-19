/** Display constants and pure formatting helpers used across client views. */

/** The three languages the engine speaks; `short` labels the chips and tags. */
export const LANGS = [
  { code: 'zh', short: '中', name: '中文' },
  { code: 'ja', short: '日', name: '日本語' },
  { code: 'en', short: 'EN', name: 'English' },
]
export const LANG_TAGS = Object.fromEntries(LANGS.map(lang => [lang.code, lang.short]))
/** The shared `<datalist>` id behind the speaker rename field. */
export const NAME_LIST_ID = 'speaker-names'

/** React key or DOM id in one `prefix-id` shape. */
export const domKey = (prefix, value) => `${prefix}-${value}`

/** Minutes files carry `<a id="…"></a>` anchors next to their headings. */
export const stripAnchors = text => String(text).replace(/<a\s+id="[^"]*"><\/a>/gi, '')

/** The wording shown to the reader: AI revised text when present, raw ASR otherwise. */
export const displayText = caption =>
  caption && caption.ai && typeof caption.ai.text === 'string' && caption.ai.text
    ? caption.ai.text
    : String(caption?.text ?? '')

export function fmtTime(seconds) {
  const m = Math.floor((seconds || 0) / 60)
  const s = Math.floor((seconds || 0) % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/** Elapsed time for a running clock: `mm:ss`, growing to `h:mm:ss` past an hour. */
export function fmtElapsed(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0))
  const hours = Math.floor(total / 3600)
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

/** The id a meeting directory carries: `YYYYMMDD-HHMMSS`, optionally under `/recut`. */
const ID_DATE = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/

/**
 * When a meeting started: the ISO `startedAt` when it parses, otherwise the
 * timestamp inside its directory id, otherwise null.
 */
export function meetingDate(id, startedAt) {
  const fromIso = startedAt ? new Date(startedAt) : null
  if (fromIso && !Number.isNaN(fromIso.getTime())) return fromIso
  const match = ID_DATE.exec(String(id ?? ''))
  if (!match) return null
  return new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
  )
}

/**
 * The locale dates are formatted in: the DSH page's own `<html lang>` when it
 * sets one, else the browser's preferred language (what `undefined` would use).
 */
export function uiLocale() {
  const document_ = typeof document !== 'undefined' ? document : null
  const nav = typeof navigator !== 'undefined' ? navigator : null
  const lang = document_ && document_.documentElement ? String(document_.documentElement.lang ?? '').trim() : ''
  return lang || (nav && (nav.language || (nav.languages && nav.languages[0]))) || undefined
}

/** Short date and clock time for a list row, in the given locale; the raw id when nothing parses. */
export function meetingDateLabel(id, startedAt, locale) {
  const when = meetingDate(id, startedAt)
  if (!when) return { date: String(id ?? ''), time: '', fallback: true }
  return {
    date: when.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' }),
    time: when.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }),
    fallback: false,
  }
}

/** A date-based title for a meeting nobody has named yet. */
export function meetingFallbackTitle(id, startedAt, locale) {
  const when = meetingDate(id, startedAt)
  if (!when) return String(id ?? '')
  return when.toLocaleString(locale, { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
