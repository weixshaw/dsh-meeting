/**
 * Search across saved meetings.
 *
 * Every meeting is read in full on each request: a personal archive is a few
 * hundred meetings of a few hundred kilobytes, and the alternative — an index
 * that can go stale against a re-cut or a rename — is the kind of cache that
 * silently answers wrong. Text matches are case-insensitive and literal.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MEETING_FILES, meetingSummary, readMeetingCaptions, readMeetingMeta } from './meeting-files.js'
import { readMeetingInfo } from './meeting-info.js'

/** Characters kept on each side of a hit when cutting a snippet. */
const SNIPPET_RADIUS = 40
/** The most meetings one search answers with. */
const DEFAULT_LIMIT = 50

/** A date filter as an inclusive ISO-day boundary in UTC; invalid input is ignored. */
function dayBound(value, end) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const at = Date.parse(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`)
  return Number.isFinite(at) ? at : null
}

/**
 * The first caption containing `needle`, cut to a readable window.
 *
 * @param {string} text
 * @param {string} needle lower-case
 * @returns {string|null}
 */
export function snippetOf(text, needle) {
  const at = text.toLowerCase().indexOf(needle)
  if (at < 0) return null
  const from = Math.max(0, at - SNIPPET_RADIUS)
  const to = Math.min(text.length, at + needle.length + SNIPPET_RADIUS)
  return `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`
}

/**
 * Search the saved meetings.
 *
 * @param {{root: string, ids: string[],
 *          query: {q?: string, project?: string, tag?: string, from?: string, to?: string, limit?: number}}} options
 * @returns {Array<object>} summaries with `matches` and `snippet`, newest first
 */
export function searchMeetings({ root, ids, query }) {
  const q = typeof query.q === 'string' ? query.q.trim().toLowerCase() : ''
  const project = typeof query.project === 'string' ? query.project.trim() : ''
  const tag = typeof query.tag === 'string' ? query.tag.trim().toLowerCase() : ''
  const from = dayBound(query.from, false)
  const to = dayBound(query.to, true)
  const limit = Math.max(1, Math.min(200, Math.trunc(Number(query.limit)) || DEFAULT_LIMIT))
  const selective = q !== '' || project !== '' || tag !== '' || from !== null || to !== null

  const hits = []
  for (const id of ids) {
    const dir = join(root, id)
    const summary = meetingSummary(root, id)
    const info = summary.info
    if (project && info.project !== project) continue
    if (tag && !info.tags.some(item => item.toLowerCase() === tag)) continue
    const startedAt = Date.parse(summary.startedAt)
    if (from !== null && !(startedAt >= from)) continue
    if (to !== null && !(startedAt <= to)) continue
    if (!selective) {
      hits.push(summary)
      continue
    }
    if (!q) {
      hits.push(summary)
      continue
    }
    let matches = 0
    let snippet = null
    const count = text => {
      if (typeof text !== 'string' || text === '') return
      let at = text.toLowerCase().indexOf(q)
      while (at >= 0) {
        matches += 1
        if (!snippet) snippet = snippetOf(text, q)
        at = text.toLowerCase().indexOf(q, at + q.length)
      }
    }
    count(info.title)
    count(info.project)
    count(info.notes)
    for (const item of info.tags) count(item)
    let minutes = null
    try {
      minutes = readFileSync(join(dir, MEETING_FILES.minutes), 'utf8')
    } catch {}
    count(minutes)
    for (const caption of readMeetingCaptions(dir)) {
      count(caption.text)
      count(caption.refined)
      count(caption.ai?.text)
      for (const line of Object.values(caption.translations ?? {})) count(String(line))
    }
    if (matches === 0) continue
    hits.push({ ...summary, matches, snippet })
  }
  hits.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
  return hits.slice(0, limit)
}

/** Distinct projects and tags across the saved meetings, for the filter controls. */
export function meetingFacets(root, ids) {
  const projects = new Set()
  const tags = new Set()
  for (const id of ids) {
    const info = readMeetingInfo(root, id)
    if (info.project) projects.add(info.project)
    for (const tag of info.tags) tags.add(tag)
  }
  return { projects: [...projects].sort(), tags: [...tags].sort() }
}

export { readMeetingMeta }
