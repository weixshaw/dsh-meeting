/**
 * Render one saved meeting for the four export formats.
 *
 * Everything is derived from the same caption list the page shows (names and
 * translations already applied), so an export never disagrees with the screen.
 * Timestamps are wall-clock offsets from the start of the recording.
 */

/** `m:ss` or `h:mm:ss`, for reading. */
export function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}

/** `HH:MM:SS,mmm`, the SRT cue time. */
export function formatSrt(seconds) {
  const total = Math.max(0, Number(seconds) || 0)
  const ms = Math.round((total - Math.floor(total)) * 1000)
  const whole = Math.floor(total) + (ms === 1000 ? 1 : 0)
  const h = Math.floor(whole / 3600)
  const m = Math.floor((whole % 3600) / 60)
  const s = whole % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`
}

/** A filesystem-safe stem from the title, else the id. */
export function exportStem(summary) {
  const title = String(summary?.info?.title ?? '').trim()
  const base = (title || String(summary?.id ?? 'meeting'))
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return base || 'meeting'
}

const FORMATS = Object.freeze({
  md: { contentType: 'text/markdown; charset=utf-8', ext: 'md' },
  json: { contentType: 'application/json; charset=utf-8', ext: 'json' },
  srt: { contentType: 'application/x-subrip; charset=utf-8', ext: 'srt' },
  txt: { contentType: 'text/plain; charset=utf-8', ext: 'txt' },
})

export function exportFormats() {
  return Object.keys(FORMATS)
}

/** The speaker label a line carries: the name the user gave, else the group tag. */
function speakerLabel(caption) {
  if (caption.speakerName) return String(caption.speakerName)
  if (caption.speaker) return String(caption.speaker)
  return null
}

function translationLines(caption) {
  const map = caption.translations
  if (!map || typeof map !== 'object') return []
  return Object.entries(map)
    .filter(([, line]) => typeof line === 'string' && line !== '')
    .map(([lang, line]) => ({ lang, line }))
}

function renderMarkdown({ summary, captions, minutes, speakers }) {
  const info = summary.info
  const lines = []
  const title = info.title || summary.id
  lines.push(`# ${title}`, '')
  const facts = []
  facts.push(`- 时间：${summary.startedAt}`)
  if (summary.durationSeconds != null) facts.push(`- 时长：${formatClock(summary.durationSeconds)}`)
  if (info.project) facts.push(`- 项目：${info.project}`)
  if (info.tags.length > 0) facts.push(`- 标签：${info.tags.map(tag => `\`${tag}\``).join(' ')}`)
  if (Array.isArray(speakers?.groups) && speakers.groups.length > 0) {
    const names = speakers.groups.map(group => group.name ?? group.speaker ?? group.id).filter(Boolean)
    if (names.length > 0) facts.push(`- 发言人：${names.join('、')}`)
  }
  lines.push(...facts, '')
  if (info.notes) lines.push('> ' + info.notes.replace(/\n/g, '\n> '), '')
  lines.push('## 转写', '')
  for (const caption of captions) {
    const who = speakerLabel(caption)
    lines.push(
      `**[${formatClock(caption.t0)}]${who ? ` ${who}` : ''}** ${caption.ai?.text ?? caption.refined ?? caption.text}`,
    )
    for (const { lang, line } of translationLines(caption)) lines.push(`- ${lang}: ${line}`)
  }
  if (minutes) lines.push('', '## 纪要', '', minutes)
  return lines.join('\n') + '\n'
}

function renderText({ captions }) {
  return (
    captions
      .map(
        caption => `[${formatClock(caption.t0)}]${caption.speaker ? ` ${speakerLabel(caption)}:` : ''} ${caption.text}`,
      )
      .join('\n') + '\n'
  )
}

function renderSrt({ captions }) {
  return captions
    .map((caption, index) => `${index + 1}\n${formatSrt(caption.t0)} --> ${formatSrt(caption.t1)}\n${caption.text}\n`)
    .join('\n')
}

/**
 * @param {string} format md | json | srt | txt
 * @param {{summary: object, captions: object[], minutes: string|null, speakers: object|null, meta?: object}} meeting
 * @returns {{body: string, contentType: string, filename: string}}
 */
export function renderExport(format, meeting) {
  const spec = FORMATS[format]
  if (!spec) throw new Error(`unsupported export format: ${format}`)
  let body
  switch (format) {
    case 'md':
      body = renderMarkdown(meeting)
      break
    case 'json':
      body =
        JSON.stringify(
          {
            id: meeting.summary.id,
            info: meeting.summary.info,
            startedAt: meeting.summary.startedAt,
            durationSeconds: meeting.summary.durationSeconds,
            meta: meeting.meta ?? null,
            speakers: meeting.speakers,
            captions: meeting.captions,
            minutes: meeting.minutes,
          },
          null,
          2,
        ) + '\n'
      break
    case 'srt':
      body = renderSrt(meeting)
      break
    default:
      body = renderText(meeting)
  }
  return { body, contentType: spec.contentType, filename: `${exportStem(meeting.summary)}.${spec.ext}` }
}

/**
 * `Content-Disposition` for a UTF-8 filename. Browsers that read `filename*`
 * get the real name; the plain `filename` is an ASCII fallback, which for a
 * title with no Latin letters in it is the meeting id rather than a row of
 * underscores.
 *
 * @param {string} filename
 * @param {string} [fallbackStem] used when the ASCII form would carry no letters
 */
export function contentDisposition(filename, fallbackStem = 'meeting') {
  const dot = filename.lastIndexOf('.')
  const stem = dot > 0 ? filename.slice(0, dot) : filename
  const ext = dot > 0 ? filename.slice(dot) : ''
  const asciiStem = stem.replace(/[^\x20-\x7e]+/g, '_').replace(/"/g, '_')
  const plain = /[a-z0-9]/i.test(asciiStem) ? `${asciiStem}${ext}` : `${fallbackStem}${ext}`
  return `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}
