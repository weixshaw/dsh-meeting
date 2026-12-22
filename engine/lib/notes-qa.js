/**
 * Per-meeting notes and AI questions, kept beside the transcript:
 * `notes.md` is the human's own text; `qa.json` is the list of questions and
 * their answers. Both travel with the meeting directory.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const NOTES_FILE = 'notes.md'
export const QA_FILE = 'qa.json'

/** The user's notes for the meeting in `dir`; empty when there are none yet. */
export function readNotes(dir) {
  if (!dir) return ''
  try {
    return readFileSync(join(dir, NOTES_FILE), 'utf8')
  } catch {
    return ''
  }
}

export function writeNotes(dir, text) {
  const target = join(dir, NOTES_FILE)
  writeFileSync(`${target}.tmp`, String(text ?? ''))
  renameSync(`${target}.tmp`, target)
}

/** `[{ qid, q, a?, error?, at, pending }]` for the meeting in `dir`. */
export function readQa(dir) {
  if (!dir) return []
  try {
    const parsed = JSON.parse(readFileSync(join(dir, QA_FILE), 'utf8'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function writeQa(dir, items) {
  const target = join(dir, QA_FILE)
  writeFileSync(`${target}.tmp`, `${JSON.stringify(items, null, 2)}\n`)
  renameSync(`${target}.tmp`, target)
}

/** One question's id; unique within a meeting even when asked in the same millisecond. */
export function questionId(now = Date.now(), salt = Math.random()) {
  return `q${now.toString(36)}${Math.floor(salt * 1e6).toString(36)}`
}

/** A question as stored: trimmed, one line breaks kept, bounded to a sane length. */
export function cleanQuestion(value) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, 2000)
}
