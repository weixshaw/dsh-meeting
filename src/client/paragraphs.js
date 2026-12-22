/**
 * Readable paragraphs for a dialogue turn.
 *
 * A turn is one speaker's continuous stretch, which can run for minutes. Its
 * speech-recognition captions are the natural segments; a single caption that
 * is itself very long is broken at sentence boundaries, and a caption with no
 * punctuation at all is broken near `max` characters.
 */

const SENTENCE_END = '。！？!?；;…\n'
const TRAILING_CLOSERS = '”’）)]」』】"\''

function sentences(text) {
  const out = []
  let current = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    current += char
    const ends = SENTENCE_END.includes(char) || (char === '.' && (i + 1 >= text.length || /\s/.test(text[i + 1])))
    if (!ends) continue
    while (i + 1 < text.length && TRAILING_CLOSERS.includes(text[i + 1])) current += text[++i]
    if (current.trim()) out.push(current.trim())
    current = ''
  }
  if (current.trim()) out.push(current.trim())
  return out
}

/** Break one very long run without punctuation near `max`, preferring a comma or space. */
function breakLong(piece, max) {
  if (piece.length <= max * 1.5) return [piece]
  const out = []
  let rest = piece
  while (rest.length > max * 1.5) {
    let cut = -1
    for (let i = Math.min(max, rest.length - 1); i > max * 0.4; i--) {
      if ('，,、 \t'.includes(rest[i])) {
        cut = i + (rest[i] === ' ' || rest[i] === '\t' ? 0 : 1)
        break
      }
    }
    if (cut < 0) cut = max
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) out.push(rest)
  return out
}

/**
 * Split one run of text into paragraphs: sentences are grouped until the
 * paragraph reaches about `min` characters, never much beyond `max` unless a
 * single sentence is that long.
 */
export function splitParagraphs(text, { min = 70, max = 170 } = {}) {
  const source = String(text ?? '').trim()
  if (!source) return []
  const out = []
  let current = ''
  for (const sentence of sentences(source)) {
    for (const piece of breakLong(sentence, max)) {
      if (current && (current.length >= min || current.length + piece.length > max)) {
        out.push(current.trim())
        current = ''
      }
      current += piece
    }
  }
  if (current.trim()) out.push(current.trim())
  return out
}

/**
 * Paragraphs of one turn: `[{ text, captionId?, t0?, t1?, source?, first? }]`.
 * Each paragraph that starts a caption has `first: true` and carries the
 * caption's id and times, so it can jump to or play that segment.
 */
export function turnParagraphs(turn, captionsById) {
  const ids = Array.isArray(turn?.captionIds) ? turn.captionIds : []
  const captions = ids.map(id => captionsById && captionsById.get(String(id))).filter(Boolean)
  if (captions.length > 0) {
    const out = []
    for (const caption of captions) {
      splitParagraphs(caption.text ?? '').forEach((text, index) => {
        out.push({
          text,
          captionId: String(caption.id),
          t0: caption.t0,
          t1: caption.t1,
          source: caption.source,
          first: index === 0,
        })
      })
    }
    return out
  }
  // No caption texts to go by (an old record, a partial window): split the turn's own text.
  return splitParagraphs(turn?.text ?? '').map((text, index) => ({
    text,
    captionId: ids[0],
    t0: turn?.t0,
    t1: turn?.t1,
    source: turn?.source,
    first: index === 0,
  }))
}
