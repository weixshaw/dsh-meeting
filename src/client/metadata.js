/**
 * Meeting metadata and library rules: tag parsing, facets and search filters.
 *
 * Pure so the editor, the library view and the Node tests share one meaning of
 * "a tag" and one query shape for `GET /meetings/search`.
 */

/** Bounds mirroring the engine's `meeting.json` limits, so a save is rarely refused. */
export const TAG_LIMITS = Object.freeze({ tags: 20, length: 40 })

/**
 * Chips from a tag field. ASCII and full-width commas, `、`, semicolons and
 * line breaks separate; surrounding space is trimmed; duplicates are ignored
 * by case; the engine's bounds apply.
 *
 * @param {string|string[]} text
 * @returns {string[]}
 */
export function parseTags(text) {
  const parts = Array.isArray(text) ? text : String(text ?? '').split(/[,，、;\n]+/)
  const seen = new Set()
  const tags = []
  for (const part of parts) {
    const tag = String(part ?? '')
      .trim()
      .slice(0, TAG_LIMITS.length)
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length >= TAG_LIMITS.tags) break
  }
  return tags
}

/** The distinct projects and tags of a meeting list, blanks removed, sorted. */
export function facetsOf(list) {
  const projects = new Set()
  const tags = new Set()
  for (const item of list ?? []) {
    const info = item?.info ?? {}
    if (info.project) projects.add(String(info.project))
    for (const tag of info.tags ?? []) if (tag) tags.add(String(tag))
  }
  return { projects: [...projects].sort(), tags: [...tags].sort() }
}

/** Whether any filter narrows the library; none means "the plain list". */
export const hasLibraryFilter = filter =>
  Boolean(filter && (String(filter.q ?? '').trim() || filter.project || filter.tag || filter.from || filter.to))

/** Query string for `GET /meetings/search`; blank filters are left out. */
export function searchParams(filter) {
  const params = new URLSearchParams()
  const q = String(filter?.q ?? '').trim()
  if (q) params.set('q', q)
  for (const key of ['project', 'tag', 'from', 'to']) {
    const value = String(filter?.[key] ?? '').trim()
    if (value) params.set(key, value)
  }
  return params
}

/** What a row is called: the user's title, then the minutes heading, then a fallback. */
export const meetingTitleOf = (item, fallback = '') => String(item?.info?.title || item?.title || fallback || '').trim()

/** A tag chip toggles its own filter: pressing the active tag clears it. */
export const toggleTag = (filter, tag) =>
  filter?.tag === tag ? { ...filter, tag: '' } : { ...filter, tag: String(tag ?? '') }
