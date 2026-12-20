/**
 * User metadata for a meeting: title, project, tags and notes.
 *
 * Kept in `meeting.json` beside the engine's own `meta.json`, so the system
 * fields and the user's words never share a writer. The file is replaced
 * atomically and only through `writeMeetingInfo`, which also bounds every field
 * so a pasted novel cannot make the history list heavy for every meeting.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MEETING_FILES } from '../lib/contracts.js'
import { writeFileAtomic } from './lib/atomic-file.js'

/** Field bounds: characters per string, tags per meeting, characters per tag. */
export const INFO_LIMITS = Object.freeze({ title: 200, project: 100, tags: 20, tag: 40, notes: 20000 })

/** The shape every reader can rely on, even for a meeting that has no file yet. */
export function emptyInfo() {
  return { title: '', project: '', tags: [], notes: '', updatedAt: null, classified: false }
}

const clip = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

/**
 * Tags as the file stores them: trimmed, deduplicated ignoring case, bounded.
 * A comma (ASCII or CJK), a 、 or a newline always separates tags, whether the
 * value arrives as one string — what a text field naturally produces — or as
 * the chips a list control sends.
 *
 * @param {unknown} value
 * @returns {string[]}
 */
export function normalizeTags(value) {
  const items = Array.isArray(value) ? value : [value]
  const list = items.flatMap(item => (typeof item === 'string' ? item.split(/[,，、\n]/) : []))
  const seen = new Set()
  const tags = []
  for (const item of list) {
    const tag = clip(String(item ?? ''), INFO_LIMITS.tag)
    const key = tag.toLowerCase()
    if (!tag || seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length >= INFO_LIMITS.tags) break
  }
  return tags
}

/**
 * Normalise a stored document or a patch: only known keys, every value bounded.
 * Keys absent from a patch stay absent so a partial patch can be merged.
 *
 * @param {Record<string, unknown>} value
 * @returns {Partial<ReturnType<typeof emptyInfo>>}
 */
export function normalizeInfo(value) {
  const source = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
  /** @type {Partial<ReturnType<typeof emptyInfo>>} */
  const out = {}
  if ('title' in source) out.title = clip(source.title, INFO_LIMITS.title)
  if ('project' in source) out.project = clip(source.project, INFO_LIMITS.project)
  if ('tags' in source) out.tags = normalizeTags(source.tags)
  if ('notes' in source) out.notes = typeof source.notes === 'string' ? source.notes.slice(0, INFO_LIMITS.notes) : ''
  if (typeof source.updatedAt === 'string') out.updatedAt = source.updatedAt
  // Engine-owned: the classifier sets it once it has titled this meeting.
  if (typeof source.classified === 'boolean') out.classified = source.classified
  return out
}

/**
 * The meeting's metadata, or the empty shape when there is no readable file.
 * A torn file is read as empty rather than thrown: the list must answer.
 *
 * @param {string} root
 * @param {string} id
 */
export function readMeetingInfo(root, id) {
  try {
    return { ...emptyInfo(), ...normalizeInfo(JSON.parse(readFileSync(join(root, id, MEETING_FILES.info), 'utf8'))) }
  } catch {
    return emptyInfo()
  }
}

/**
 * Merge a patch into the meeting's metadata and replace the file atomically.
 *
 * @param {string} root
 * @param {string} id
 * @param {Record<string, unknown>} patch only the keys present are changed
 * @returns {ReturnType<typeof emptyInfo>}
 */
export function writeMeetingInfo(root, id, patch) {
  const current = readMeetingInfo(root, id)
  const next = { ...current, ...normalizeInfo(patch), updatedAt: new Date().toISOString() }
  const document = normalizeInfo(next)
  writeFileAtomic(join(root, id, MEETING_FILES.info), JSON.stringify(document, null, 2) + '\n')
  return { ...emptyInfo(), ...document }
}
