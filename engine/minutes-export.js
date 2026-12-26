/**
 * Save minutes outside the meeting directory, in a folder the user chose.
 *
 * The meeting directory stays the source of truth; this is a reading copy for
 * a notes vault. One file per meeting, `<YYYY-MM-DD> <title>.md`, under a
 * folder named after the project (未分类 when none), with front matter that
 * names the meeting so a later export can find and replace the old copy when
 * the title or project changes.
 *
 * The page's citation anchors only work inside DSH, so the copy shows plain
 * times, and the dialogue follows the minutes: the note then stands alone,
 * and a time in the minutes can be found in the record below it.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { MEETING_FILES, meetingSummary, readMeetingCaptions, readMinutesTitle } from './meeting-files.js'
import { writeFileAtomic } from './lib/atomic-file.js'
import { formatClock } from './meeting-export.js'
import { buildTurns, numberedSources, turnLabel } from './meeting-turns.js'
import { speakerOrdinals } from '../lib/speaker-labels.js'

/** The folder for meetings without a project. */
export const UNCATEGORIZED = '未分类'

/** A path segment that is safe on every filesystem and still readable. */
function safeSegment(value, max = 80) {
  const cleaned = String(value ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim()
  return cleaned || null
}

/** `YYYY-MM-DD` in the local zone, the way a notes folder is browsed. */
function localDate(iso) {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return 'unknown-date'
  const pad = n => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

/** The front matter every copy carries; `meeting` is what finds it again. */
function frontMatter(fields) {
  const lines = ['---']
  for (const [key, value] of Object.entries(fields)) {
    if (value === null || value === undefined || value === '') continue
    if (Array.isArray(value)) lines.push(`${key}: [${value.map(item => JSON.stringify(String(item))).join(', ')}]`)
    else lines.push(`${key}: ${JSON.stringify(String(value))}`)
  }
  lines.push('---', '')
  return lines.join('\n')
}

/** Whether a markdown file in the vault belongs to `id`. */
function belongsTo(path, id) {
  let head
  try {
    head = readFileSync(path, 'utf8').slice(0, 2000)
  } catch {
    return false
  }
  return head.startsWith('---') && new RegExp(`^meeting: ${JSON.stringify(id)}$`, 'm').test(head)
}

/** Every markdown file directly under `dir` and its project folders. */
function vaultFiles(dir) {
  const out = []
  let level1
  try {
    level1 = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of level1) {
    const path = join(dir, entry.name)
    if (entry.isFile() && entry.name.endsWith('.md')) out.push(path)
    else if (entry.isDirectory() && !entry.name.startsWith('.')) {
      try {
        for (const name of readdirSync(path)) if (name.endsWith('.md')) out.push(join(path, name))
      } catch {}
    }
  }
  return out
}

/**
 * Write (or move) the vault copy of one meeting's minutes.
 *
 * @param {{root: string, id: string, dir: string}} options
 * @returns {{path: string, moved: boolean}|null} null when the meeting has no minutes yet
 */
export function exportMinutes({ root, id, dir, prepare = captions => captions }) {
  const minutesPath = join(root, id, MEETING_FILES.minutes)
  if (!existsSync(minutesPath)) return null
  const summary = meetingSummary(root, id)
  // The archive's title heads the note; page anchors become plain times.
  let minutes = readFileSync(minutesPath, 'utf8')
  if (summary.info.title) minutes = minutes.replace(/^# .*$/m, `# ${summary.info.title}`)
  minutes = minutes.replace(/\[([^\]]+)\]\(#[^)]*\)/g, '$1')
  const project = safeSegment(summary.info.project) ?? UNCATEGORIZED
  const title = safeSegment(summary.title ?? readMinutesTitle(join(root, id)) ?? id, 60) ?? id
  const folder = join(dir, project)
  const target = join(folder, `${localDate(summary.startedAt)} ${title}.md`)

  // The previous copy of this meeting, wherever the old title or project put it.
  let moved = false
  for (const path of vaultFiles(dir)) {
    if (path === target) continue
    if (belongsTo(path, id)) {
      try {
        unlinkSync(path)
        moved = true
      } catch {}
    }
  }

  const body =
    frontMatter({
      meeting: id,
      title: summary.title,
      date: summary.startedAt,
      duration: summary.durationSeconds != null ? formatClock(summary.durationSeconds) : null,
      project: summary.info.project || null,
      tags: summary.info.tags,
      source: summary.importedFrom ?? 'recording',
    }) + minutes
  // The dialogue as the page shows it, so the note stands alone.
  const turns = buildTurns(prepare(readMeetingCaptions(join(root, id))))
  const numbered = numberedSources(turns)
  const speakerNumbers = speakerOrdinals(turns)
  const dialogue = turns
    .map(turn => `**[${formatClock(turn.t0)}] ${turnLabel(turn, numbered, { speakerNumbers })}** ${turn.text}`)
    .join('\n\n')
  mkdirSync(folder, { recursive: true })
  writeFileAtomic(target, body + (dialogue ? `\n## 对话记录\n\n${dialogue}\n` : ''))
  return { path: target, moved }
}

/**
 * Export every meeting that has minutes, or only `ids`.
 *
 * @param {{root: string, dir: string, ids?: string[], listIds: () => string[]}} options
 * @returns {{dir: string, exported: Array<{id: string, path: string}>, skipped: string[]}}
 */
export function exportAllMinutes({ root, dir, ids, listIds }) {
  const targets = Array.isArray(ids) && ids.length > 0 ? ids : listIds()
  const exported = []
  const skipped = []
  for (const id of targets) {
    try {
      const result = exportMinutes({ root, id, dir })
      if (result) exported.push({ id, path: result.path })
      else skipped.push(id)
    } catch (error) {
      console.error(`[engine] minutes export failed for ${id}:`, error.message)
      skipped.push(id)
    }
  }
  return { dir, exported, skipped }
}
