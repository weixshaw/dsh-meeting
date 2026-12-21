/**
 * Echo between the two capture tracks: the computer plays the remote meeting
 * through speakers, the microphone hears it too, and both tracks transcribe
 * the same sentence. These helpers decide whether a microphone caption is just
 * the remote one heard again, so a dual-track recording keeps a single copy.
 *
 * The comparison is deliberately conservative: a real in-person speaker talking
 * over the remote side stays, because their words differ.
 */

/** Text for comparison: lower case, without whitespace, punctuation or symbols. */
export function echoNormalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '')
}

function bigrams(text) {
  const counts = new Map()
  const normalized = echoNormalize(text)
  for (let i = 0; i < normalized.length - 1; i++) {
    const gram = normalized.slice(i, i + 2)
    counts.set(gram, (counts.get(gram) ?? 0) + 1)
  }
  return counts
}

/**
 * How much of the shorter utterance's character bigrams the longer one
 * contains: 1.00 for the same words, about 0.8 for the same sentence heard
 * twice with a few speech-recognition differences.
 */
export function echoSimilarity(a, b) {
  const left = bigrams(a)
  const right = bigrams(b)
  if (left.size === 0 || right.size === 0) return 0
  const [small, large] = left.size <= right.size ? [left, right] : [right, left]
  let shared = 0
  let total = 0
  for (const [gram, count] of small) {
    shared += Math.min(count, large.get(gram) ?? 0)
    total += count
  }
  return total === 0 ? 0 : shared / total
}

/**
 * Is `candidate` the same speech as `keep`, heard again on the other source?
 * `keep` is the track to keep (the remote one); `candidate` is the microphone copy.
 */
export function isEchoDuplicate(keep, candidate) {
  if (!keep || !candidate) return false
  if (!keep.source || !candidate.source || keep.source === candidate.source) return false
  // Very short utterances ("好的", "对") match by chance; only longer ones are echoed.
  if (Math.min(echoNormalize(keep.text).length, echoNormalize(candidate.text).length) < 6) return false
  const keepStart = Number(keep.t0)
  const keepEnd = Number(keep.t1)
  const candidateStart = Number(candidate.t0)
  const candidateEnd = Number(candidate.t1)
  if (![keepStart, keepEnd, candidateStart, candidateEnd].every(Number.isFinite)) return false
  const overlap = Math.min(keepEnd, candidateEnd) - Math.max(keepStart, candidateStart)
  const shorter = Math.min(keepEnd - keepStart, candidateEnd - candidateStart)
  // The echo lags a little and may be cut or padded differently, so compare
  // against the shorter of the two spans and ask for at least half of it.
  if (shorter <= 0 || overlap < shorter * 0.5) return false
  return echoSimilarity(keep.text, candidate.text) >= 0.7
}
