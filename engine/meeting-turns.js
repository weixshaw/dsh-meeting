/**
 * Speaker turns: the dialogue a meeting actually is.
 *
 * Captions are cut by silence, so one person's sentence may span three of them
 * and two people may share one. A turn is what a reader wants: everything one
 * speaker said between two handovers. Consecutive captions with the same
 * speaker key are merged while the pause between them stays short; the key is
 * the speaker the diarizer assigned, falling back to the recording track, so a
 * meeting that has not been separated yet still reads as 我 / 对方 on two tracks.
 *
 * Pure: the page, the exports and the tests all build the same turns from the
 * same captions.
 */
import { CJK_WORD, CJK_WORD_SOURCE } from '../lib/cjk.js'
import { speakerNumber } from '../lib/speaker-labels.js'

/** A pause longer than this ends a turn even if nobody else spoke. */
export const TURN_GAP_SECONDS = 45

/** Four digits, like caption ids; the page uses them as anchors. */
const turnId = index => `t${String(index).padStart(4, '0')}`

/**
 * Who said a caption, as a stable key and a display label hint.
 *
 * @param {{speaker?: unknown, speakerName?: unknown, source?: unknown}} caption
 * @returns {{key: string, speaker: string|null, name: string|null, source: string|null}}
 */
export function speakerOf(caption) {
  const source = typeof caption.source === 'string' && caption.source ? caption.source : null
  const speaker = caption.speaker === undefined || caption.speaker === null ? null : String(caption.speaker)
  const name = typeof caption.speakerName === 'string' && caption.speakerName.trim() ? caption.speakerName.trim() : null
  return { key: `${source ?? ''}|${speaker ?? ''}`, speaker, name, source }
}

/** The text a reader should see: an accepted AI revision, else the recognised text. */
const textOf = caption => String(caption.ai?.text ?? caption.text ?? '').trim()

/** Whitespace between two CJK characters: the reader wants the words closed up. */
const CJK_SPACING = new RegExp(`(?<=[${CJK_WORD_SOURCE}])\\s+(?=[${CJK_WORD_SOURCE}])`, 'gu')

/** Join caption texts into one paragraph: CJK closes up, everything else keeps a space. */
export function joinTexts(texts) {
  return texts.filter(Boolean).join(' ').replace(/\s+/g, ' ').replace(CJK_SPACING, '').trim()
}

/**
 * Group captions into speaker turns.
 *
 * @param {Array<object>} captions in time order
 * @param {{maxGapSeconds?: number}} [options]
 * @returns {Array<{id: string, source: string|null, speaker: string|null, name: string|null,
 *                   t0: number, t1: number, count: number, text: string, captionIds: string[],
 *                   translations: Record<string, string>}>}
 */
export function buildTurns(captions, { maxGapSeconds = TURN_GAP_SECONDS } = {}) {
  const turns = []
  let current = null
  for (const caption of captions) {
    const who = speakerOf(caption)
    const text = textOf(caption)
    if (!text) continue
    const t0 = Number(caption.t0 ?? 0)
    const t1 = Number(caption.t1 ?? t0)
    const contiguous = current && current.key === who.key && t0 - current.t1 <= maxGapSeconds
    if (contiguous) {
      current.texts.push(text)
      current.t1 = Math.max(current.t1, t1)
      current.count += 1
      current.captionIds.push(String(caption.id))
      for (const [lang, line] of Object.entries(caption.translations ?? {})) {
        if (typeof line === 'string' && line.trim()) {
          const list = current.translationLists.get(lang) ?? []
          list.push(line.trim())
          current.translationLists.set(lang, list)
        }
      }
      continue
    }
    if (current) turns.push(current)
    current = {
      id: turnId(turns.length + 1),
      key: who.key,
      source: who.source,
      speaker: who.speaker,
      name: who.name,
      t0,
      t1,
      count: 1,
      texts: [text],
      captionIds: [String(caption.id)],
      translationLists: new Map(),
    }
    for (const [lang, line] of Object.entries(caption.translations ?? {})) {
      if (typeof line === 'string' && line.trim()) current.translationLists.set(lang, [line.trim()])
    }
  }
  if (current) turns.push(current)
  return turns.map(turn => {
    const { key, texts, translationLists, ...rest } = turn
    return {
      ...rest,
      text: joinTexts(texts),
      translations: Object.fromEntries([...translationLists].map(([lang, lines]) => [lang, joinTexts(lines)])),
    }
  })
}

/** CJK detection for callers that need to label a text run. */
export { CJK_WORD }

/**
 * Tracks the diarizer split into several speakers. On such a track a bare
 * track label (我 / 对方) would hide that distinction, so the speaker number
 * is shown instead.
 *
 * @param {Array<object>} turns
 * @returns {Set<string>}
 */
export function numberedSources(turns) {
  const seen = new Map()
  for (const turn of turns) {
    if (turn.speaker === null || turn.speaker === undefined) continue
    const key = turn.source ?? ''
    if (!seen.has(key)) seen.set(key, new Set())
    seen.get(key).add(String(turn.speaker))
  }
  return new Set([...seen].filter(([, speakers]) => speakers.size > 1).map(([key]) => key))
}

/**
 * The label an export gives a turn: the name the user gave, then the track
 * (我 / 对方) when that track holds one speaker, then a numbered speaker.
 *
 * @param {object} turn
 * @param {Set<string>} numbered
 * @param {{me?: string, other?: string, speaker?: (n: string) => string}} [words]
 * @returns {string}
 */
export function turnLabel(turn, numbered, words = {}) {
  const me = words.me ?? '我'
  const other = words.other ?? '对方'
  // No number to show (a legacy caption before separation) still gets a plain label.
  const speaker = words.speaker ?? (n => (n ? `说话人 ${n}` : '说话人'))
  if (turn.name) return String(turn.name)
  if (words.speakerNumbers) {
    const n = speakerNumber(turn, words.speakerNumbers)
    if (n != null) return speaker(String(n))
  }
  const source = turn.source ?? ''
  if (turn.speaker !== null && turn.speaker !== undefined && numbered.has(source)) {
    return source === 'remote' ? `${other} ${turn.speaker}` : speaker(String(turn.speaker))
  }
  if (source === 'mic') return me
  if (source === 'remote') return other
  if (turn.speaker !== null && turn.speaker !== undefined) return speaker(String(turn.speaker))
  return speaker('')
}
