/**
 * Meeting metadata, search and export over a temporary meetings root.
 *
 * No engine process: these are the pure functions the routes wrap, exercised
 * on real files so the on-disk contract (`meeting.json`) is what is tested.
 *
 *   node tools/test-meeting-info.mjs
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MEETING_FILES } from '../lib/contracts.js'
import { meetingSummary } from '../engine/meeting-files.js'
import { emptyInfo, normalizeTags, readMeetingInfo, writeMeetingInfo } from '../engine/meeting-info.js'
import { meetingFacets, searchMeetings, snippetOf } from '../engine/meeting-search.js'
import {
  contentDisposition,
  exportFormats,
  exportStem,
  formatClock,
  formatSrt,
  renderExport,
} from '../engine/meeting-export.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-info-'))
const make = (id, { startedAt, captions, minutes, meta, info } = {}) => {
  const dir = join(root, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, MEETING_FILES.meta), JSON.stringify({ startedAt, durationSeconds: 60, ...meta }))
  writeFileSync(join(dir, MEETING_FILES.transcript), captions.map(caption => JSON.stringify(caption)).join('\n') + '\n')
  if (minutes)
    writeFileSync(join(dir, MEETING_FILES.minutes), `# ${minutes.heading ?? '纪要'}\n\n${minutes.body ?? ''}`)
  if (info) writeFileSync(join(dir, MEETING_FILES.info), JSON.stringify(info))
  return dir
}
const caption = (seq, t0, t1, text, extra = {}) => ({
  seq,
  id: `s${String(seq).padStart(4, '0')}`,
  t0,
  t1,
  text,
  lang: 'zh',
  at: 1,
  ...extra,
})

try {
  // ── info: defaults, bounds, merge ──
  assert.deepEqual(emptyInfo(), { title: '', project: '', tags: [], notes: '', updatedAt: null, classified: false })
  assert.deepEqual(normalizeTags(['Alpha', 'alpha', ' beta ', '', 'x'.repeat(60), 'a,b', 'c，d']), [
    'Alpha',
    'beta',
    'x'.repeat(40),
    'a',
    'b',
    'c',
    'd',
  ])
  assert.equal(normalizeTags('one, two').length, 2, 'a comma-separated string becomes tags')

  const a = make('20260101-090000', {
    startedAt: '2026-01-01T09:00:00.000Z',
    captions: [
      caption(1, 0, 2, '讨论 Qwen3 的接入方案'),
      caption(2, 3, 5, '预算需要确认', { refined: '预算还需要再确认一下' }),
    ],
    minutes: { heading: '周会纪要', body: '决定：下周三给出方案。' },
  })
  const b = make('20260102-100000', {
    startedAt: '2026-01-02T10:00:00.000Z',
    captions: [caption(1, 0, 1, 'Hello world'), caption(2, 1, 2, '项目复盘', { ai: { text: '项目复盘与展望' } })],
    minutes: { heading: '纪要', body: '摘要：一切顺利。' },
    info: { title: '二月复盘', project: 'Phoenix', tags: ['review', 'Q1'], notes: 'line one\nline two' },
  })

  // A meeting without a file reads as empty; the minutes heading is the fallback title.
  assert.deepEqual(readMeetingInfo(root, '20260101-090000'), emptyInfo())
  assert.equal(meetingSummary(root, '20260101-090000').title, '周会纪要')
  assert.equal(meetingSummary(root, '20260102-100000').title, '二月复盘', 'the user title outranks the minutes heading')
  assert.deepEqual(meetingSummary(root, '20260102-100000').info.tags, ['review', 'Q1'])
  // An import names its file in meta.json; the library shows it as a badge.
  assert.equal(meetingSummary(root, '20260102-100000').importedFrom, null, 'a live recording has no source file')
  writeFileSync(
    join(b, MEETING_FILES.meta),
    JSON.stringify({ startedAt: '2026-01-02T10:00:00.000Z', importedFrom: 'memo.mp3' }),
  )
  assert.equal(meetingSummary(root, '20260102-100000').importedFrom, 'memo.mp3')

  // A partial patch changes only what it names, and stamps updatedAt.
  const written = writeMeetingInfo(root, '20260101-090000', {
    title: '  一月周会  ',
    tags: ['周会', '周会', 'Research'],
  })
  assert.equal(written.title, '一月周会')
  assert.deepEqual(written.tags, ['周会', 'Research'])
  assert.equal(written.project, '', 'an unnamed field stays empty')
  assert.ok(Date.parse(written.updatedAt) > 0, 'the write is stamped')
  assert.equal(
    readFileSync(join(a, MEETING_FILES.info), 'utf8'),
    JSON.stringify(written, null, 2) + '\n',
    'the file holds the document',
  )
  assert.equal(meetingSummary(root, '20260101-090000').title, '一月周会')
  const merged = writeMeetingInfo(root, '20260101-090000', { notes: 'n'.repeat(25000) })
  assert.equal(merged.title, '一月周会', 'an unrelated patch keeps the title')
  assert.equal(merged.notes.length, 20000, 'notes are bounded')
  assert.equal(merged.tags.length, 2)
  // Junk is refused by shape, not by exception.
  assert.equal(writeMeetingInfo(root, '20260101-090000', { title: 42, tags: 'not-an-array' }).title, '')
  assert.deepEqual(writeMeetingInfo(root, '20260101-090000', { tags: 7 }).tags, [])
  writeFileSync(join(a, MEETING_FILES.info), '{ torn')
  assert.deepEqual(readMeetingInfo(root, '20260101-090000'), emptyInfo(), 'a torn file reads as empty')
  // Put the document back so the search and facets below see the real tags.
  writeFileSync(join(a, MEETING_FILES.info), JSON.stringify(merged, null, 2) + '\n')

  // ── search ──
  const ids = ['20260101-090000', '20260102-100000']
  assert.equal(snippetOf('x'.repeat(50) + 'needle' + 'y'.repeat(50), 'needle').startsWith('…'), true)
  assert.equal(snippetOf('nothing here', 'needle'), null)

  const all = searchMeetings({ root, ids, query: {} })
  assert.deepEqual(
    all.map(hit => hit.id),
    ['20260102-100000', '20260101-090000'],
    'no criteria lists every meeting newest first',
  )

  const byText = searchMeetings({ root, ids, query: { q: 'qwen3' } })
  assert.deepEqual(
    byText.map(hit => hit.id),
    ['20260101-090000'],
    'caption text is searched case-insensitively',
  )
  assert.equal(byText[0].matches, 1)
  assert.ok(byText[0].snippet.includes('Qwen3'), 'the snippet shows the hit')

  const byRefined = searchMeetings({ root, ids, query: { q: '再确认' } })
  assert.deepEqual(
    byRefined.map(hit => hit.id),
    ['20260101-090000'],
    'refined text is searched',
  )
  const byAi = searchMeetings({ root, ids, query: { q: '展望' } })
  assert.deepEqual(
    byAi.map(hit => hit.id),
    ['20260102-100000'],
    'AI-corrected text is searched',
  )
  const byMinutes = searchMeetings({ root, ids, query: { q: '下周三' } })
  assert.deepEqual(
    byMinutes.map(hit => hit.id),
    ['20260101-090000'],
    'minutes are searched',
  )
  const byNotes = searchMeetings({ root, ids, query: { q: 'line two' } })
  assert.deepEqual(
    byNotes.map(hit => hit.id),
    ['20260102-100000'],
    'notes are searched',
  )
  const byTag = searchMeetings({ root, ids, query: { q: 'review' } })
  assert.deepEqual(
    byTag.map(hit => hit.id),
    ['20260102-100000'],
    'tags are searched',
  )

  const phoenix = searchMeetings({ root, ids, query: { project: 'Phoenix' } })
  assert.deepEqual(
    phoenix.map(hit => hit.id),
    ['20260102-100000'],
  )
  assert.equal('matches' in phoenix[0], false, 'a filter alone does not count matches')
  const tagged = searchMeetings({ root, ids, query: { tag: 'q1' } })
  assert.deepEqual(
    tagged.map(hit => hit.id),
    ['20260102-100000'],
    'tag filters ignore case',
  )
  const previousZone = process.env.TZ
  try {
    for (const [zone, day, start, next] of [
      ['Asia/Shanghai', '2026-01-01', '2025-12-31T16:00Z', '2026-01-01T16:00Z'],
      ['America/New_York', '2026-03-08', '2026-03-08T05:00Z', '2026-03-09T04:00Z'],
      ['America/New_York', '2026-11-01', '2026-11-01T04:00Z', '2026-11-02T05:00Z'],
    ]) {
      process.env.TZ = zone
      const first = Date.parse(start)
      const after = Date.parse(next)
      const edgeIds = [first - 1, first, after - 1, after].map((time, index) => {
        const id = `${day.replaceAll('-', '')}-00000${index}`
        make(id, { startedAt: new Date(time).toISOString(), captions: [] })
        return id
      })
      const results = searchMeetings({ root, ids: edgeIds, query: { from: day, to: day } })
      assert.deepEqual(
        results.map(hit => hit.id),
        [edgeIds[2], edgeIds[1]],
        `${zone} ${day} includes both local edges`,
      )
    }
  } finally {
    if (previousZone === undefined) delete process.env.TZ
    else process.env.TZ = previousZone
  }
  assert.deepEqual(searchMeetings({ root, ids, query: { q: 'zzz' } }), [], 'no hit is an empty list')
  assert.deepEqual(searchMeetings({ root, ids, query: { q: 'zzz', from: 'not-a-date' } }), [], 'a bad date is ignored')
  assert.equal(searchMeetings({ root, ids, query: { limit: '1' } }).length, 1)

  const facets = meetingFacets(root, ids)
  assert.deepEqual(facets, { projects: ['Phoenix'], tags: ['Q1', 'Research', 'review', '周会'] })

  // ── export ──
  assert.deepEqual(exportFormats(), ['md', 'json', 'srt', 'txt'])
  assert.equal(formatClock(0), '0:00')
  assert.equal(formatClock(125.9), '2:05')
  assert.equal(formatClock(3725), '1:02:05')
  assert.equal(formatSrt(0), '00:00:00,000')
  assert.equal(formatSrt(1.5), '00:00:01,500')
  assert.equal(formatSrt(0.9996), '00:00:01,000', 'a millisecond that rounds up carries into the second')
  assert.equal(formatSrt(59.9996), '00:01:00,000', 'and a second that rounds up carries into the minute')
  assert.equal(exportStem({ id: '20260101-090000', info: { title: 'a/b: c?' } }), 'a b c')
  assert.equal(exportStem({ id: '20260101-090000', info: {} }), '20260101-090000')
  assert.equal(
    contentDisposition('二月 复盘.md', 'id-1'),
    `attachment; filename="id-1.md"; filename*=UTF-8''%E4%BA%8C%E6%9C%88%20%E5%A4%8D%E7%9B%98.md`,
    'a title with no Latin letters falls back to the id',
  )
  assert.equal(
    contentDisposition('review Q1.md', 'id-1'),
    `attachment; filename="review Q1.md"; filename*=UTF-8''review%20Q1.md`,
  )

  const summary = meetingSummary(root, '20260102-100000')
  const captions = [
    caption(1, 0, 1.25, 'Hello world', {
      speaker: 'S1',
      speakerName: 'Alice',
      translations: { zh: '你好，世界', ja: '' },
    }),
    caption(2, 1.25, 2, '项目复盘', { speaker: 'S2', ai: { text: '项目复盘与展望' } }),
  ]
  const minutes = readFileSync(join(b, MEETING_FILES.minutes), 'utf8')
  const speakers = { groups: [{ speaker: 'S1', name: 'Alice' }, { speaker: 'S2' }] }
  const md = renderExport('md', { summary, captions, minutes, speakers }).body
  assert.ok(md.startsWith('# 二月复盘\n'), 'the title heads the document')
  assert.ok(md.includes('- 项目：Phoenix'), 'the project is listed')
  assert.ok(md.includes('- 标签：`review` `Q1`'), 'tags are listed')
  assert.ok(md.includes('- 发言人：Alice'), 'named speakers are listed')
  assert.ok(md.includes('> line one\n> line two'), 'notes are quoted')
  assert.ok(md.includes('**[0:00] Alice** 你好，世界') === false, 'the caption text, not its translation, is the line')
  assert.ok(md.includes('**[0:00] Alice** Hello world\n- zh: 你好，世界'), 'translations follow their caption')
  assert.ok(
    md.includes('**[0:01] 说话人 S2** 项目复盘与展望'),
    'AI-corrected text is preferred when present, unnamed speakers are numbered',
  )
  assert.ok(md.includes('## 对话记录'), 'the transcript is a dialogue')
  assert.ok(md.includes('## 纪要\n\n# 纪要'), 'the minutes are appended')

  const json = JSON.parse(
    renderExport('json', { summary, captions, minutes, speakers, meta: { durationSeconds: 60 } }).body,
  )
  assert.equal(json.id, '20260102-100000')
  assert.equal(json.info.title, '二月复盘')
  assert.equal(json.captions.length, 2)
  assert.equal(json.turns.length, 2, 'json carries the dialogue too')
  assert.equal(json.meta.durationSeconds, 60)

  const srt = renderExport('srt', { summary, captions }).body
  assert.equal(
    srt,
    '1\n00:00:00,000 --> 00:00:01,250\nHello world\n\n2\n00:00:01,250 --> 00:00:02,000\n项目复盘\n',
    'SRT stays caption-level',
  )
  const txt = renderExport('txt', { summary, captions }).body
  assert.equal(
    txt,
    '[0:00] Alice: Hello world\n[0:01] 说话人 S2: 项目复盘与展望\n',
    'plain text is dialogue and shows an accepted AI revision',
  )
  const file = renderExport('txt', { summary: { ...summary, info: { ...summary.info, title: '复盘' } }, captions })
  assert.equal(file.filename, '复盘.txt')
  assert.equal(file.contentType, 'text/plain; charset=utf-8')
  assert.throws(() => renderExport('pdf', { summary, captions }), /unsupported export format/)

  console.log('meeting info, search and export: all checks passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
