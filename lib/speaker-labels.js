/** Pure identity and display-order rules shared by the page, exports and minutes. */

/** Explicit diarized speakers keep source-local identity; tracks without diarization get a track identity. */
export function speakerIdentity(item) {
  if (!item) return null
  if (item.speaker != null) {
    const source = item.source === 'mic' || item.source === 'remote' ? item.source : null
    return `${source ? source + ':' : ''}${item.speaker}`
  }
  if (item.source === 'mic' || item.source === 'remote') return `track:${item.source}`
  return null
}

/** Stable meeting/display order: assign one-based numbers by first appearance. */
export function speakerOrdinals(items) {
  const numbers = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    const identity = speakerIdentity(item)
    if (identity && !numbers.has(identity) && item.speaker != null && !(Number(item.speaker) > 0)) continue
    if (identity && !numbers.has(identity)) numbers.set(identity, numbers.size + 1)
  }
  return numbers
}

/** A speaker's global ordinal, falling back to its label when no meeting map is available. */
export function speakerNumber(item, numbers = null) {
  const identity = speakerIdentity(item)
  if (identity && numbers && numbers.has(identity)) return numbers.get(identity)
  if (item && item.speaker != null && Number.isFinite(Number(item.speaker))) return Number(item.speaker)
  if (item && item.speaker == null && item.source === 'mic') return 1
  if (item && item.speaker == null && item.source === 'remote') return 2
  return null
}
