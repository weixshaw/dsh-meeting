/**
 * Images pasted into notes. The note is still plain text: each pasted image is
 * referenced the Markdown way, `![图片](notes-assets/<file>)`, and the engine
 * stores the file under `notes-assets/` in the same meeting directory.
 */
import { fmtElapsed } from './format.js'

const IMAGE_REFERENCE = /!\[[^\]]*\]\((notes-assets\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|webp|gif))\)/g

/** MIME types a pasted image may have (matching what the engine accepts). */
export const PASTE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

/** The asset names a note references, in order, once each. */
export const noteImages = text => noteImageEntries(text).map(item => item.name)

/** The Markdown for one pasted image. */
export const imageMarkdown = name => `![图片](${name})`

/** Meeting-relative time shown on each note and image. */
export const noteTimeLabel = seconds => fmtElapsed(Math.max(0, Number(seconds) || 0))

/** One timestamped note, compatible with ordinary Markdown and existing plain notes. */
export const timestampedNote = (text, seconds) => {
  const body = String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ')
  return body ? `- [${noteTimeLabel(seconds)}] ${body}` : ''
}

/** A pasted image is its own timestamped list item, so it survives editing and copying. */
export const timestampedImageMarkdown = (name, seconds) => `- [${noteTimeLabel(seconds)}] ${imageMarkdown(name)}`

/** Append one entry without rewriting existing note lines. */
export const appendNote = (text, entry) => {
  const source = String(text ?? '').replace(/\s+$/, '')
  if (!entry) return source
  return source ? `${source}\n${entry}` : entry
}

/** Images paired with the timestamp of their note line; legacy images have time null. */
export function noteImageEntries(text) {
  const out = []
  const seen = new Set()
  for (const line of String(text ?? '').split('\n')) {
    const stamp = /^\s*(?:[-*]\s+)?\[((?:\d+:)?\d{2}:\d{2})\]\s*/.exec(line)
    for (const match of line.matchAll(IMAGE_REFERENCE)) {
      if (seen.has(match[1])) continue
      seen.add(match[1])
      out.push({ name: match[1], time: stamp ? stamp[1] : null })
    }
  }
  return out
}

/**
 * The note text after `snippet` is inserted between `start` and `end` (a
 * non-empty selection is replaced). The snippet goes on its own line so the
 * image reference stays a clean Markdown paragraph.
 */
export function insertAtSelection(text, snippet, start, end) {
  const source = String(text ?? '')
  const clamp = value => Math.max(0, Math.min(Number.isFinite(value) ? value : source.length, source.length))
  const from = clamp(start)
  const to = Math.max(from, clamp(end))
  const before = source.slice(0, from)
  const after = source.slice(to)
  const prefix = before && !before.endsWith('\n') ? '\n' : ''
  const suffix = after && !after.startsWith('\n') ? '\n' : ''
  return `${before}${prefix}${snippet}${suffix}${after}`
}
