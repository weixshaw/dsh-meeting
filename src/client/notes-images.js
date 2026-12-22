/**
 * Images pasted into notes. The note is still plain text: each pasted image is
 * referenced the Markdown way, `![图片](notes-assets/<file>)`, and the engine
 * stores the file under `notes-assets/` in the same meeting directory.
 */
const IMAGE_REFERENCE = /!\[[^\]]*\]\((notes-assets\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|webp|gif))\)/g

/** MIME types a pasted image may have (matching what the engine accepts). */
export const PASTE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

/** The asset names a note references, in order, once each. */
export function noteImages(text) {
  const out = []
  for (const match of String(text ?? '').matchAll(IMAGE_REFERENCE)) {
    if (!out.includes(match[1])) out.push(match[1])
  }
  return out
}

/** The Markdown for one pasted image. */
export const imageMarkdown = name => `![图片](${name})`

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
