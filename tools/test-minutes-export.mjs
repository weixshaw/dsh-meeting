/**
 * Minutes copies in the user's notes folder, and the classifier's patch rules.
 *
 *   node tools/test-minutes-export.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MEETING_FILES } from '../lib/contracts.js'
import { UNCATEGORIZED, exportAllMinutes, exportMinutes } from '../engine/minutes-export.js'
import { writeMeetingInfo } from '../engine/meeting-info.js'
import { classifyPatch, classifyPrompt } from '../host/classify.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-minutes-root-'))
const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-minutes-vault-'))
const make = (id, { startedAt, minutes, info } = {}) => {
  mkdirSync(join(root, id), { recursive: true })
  writeFileSync(join(root, id, MEETING_FILES.meta), JSON.stringify({ startedAt, durationSeconds: 1255 }))
  writeFileSync(
    join(root, id, MEETING_FILES.transcript),
    JSON.stringify({ id: 's0001', seq: 1, t0: 0, t1: 1, text: '一', lang: 'zh', at: 1 }) + '\n',
  )
  if (minutes) writeFileSync(join(root, id, MEETING_FILES.minutes), minutes)
  if (info) writeFileSync(join(root, id, MEETING_FILES.info), JSON.stringify(info))
}
try {
  // ── export: folder by project, file by date and title, front matter names the meeting ──
  make('20260105-090000', {
    startedAt: '2026-01-05T09:00:00.000Z',
    minutes: '# 周会纪要\n\n- 决定：上线 [12:33](#s0074)\n',
  })
  make('20260106-100000', { startedAt: '2026-01-06T10:00:00.000Z' }) // no minutes yet
  assert.equal(exportMinutes({ root, id: '20260106-100000', dir }), null, 'a meeting without minutes is not exported')
  const first = exportMinutes({ root, id: '20260105-090000', dir })
  assert.equal(first.moved, false)
  assert.ok(first.path.startsWith(join(dir, UNCATEGORIZED)), 'an unfiled meeting lands in the catch-all folder')
  assert.ok(first.path.endsWith('.md'))
  const text = readFileSync(first.path, 'utf8')
  assert.ok(text.startsWith('---\n'), 'the copy carries front matter')
  assert.match(text, /^meeting: "20260105-090000"$/m)
  assert.match(text, /^duration: "20:55"$/m)
  assert.match(text, /^source: "recording"$/m)
  assert.ok(text.includes('# 周会纪要'), 'the minutes body follows the front matter')
  assert.ok(
    !existsSync(join(dir, '20260105-090000')),
    'nothing is written beside the folders for a meeting without a project',
  )

  // Filing it under a project moves the copy; the old file is gone.
  writeMeetingInfo(root, '20260105-090000', {
    title: '一月周会',
    project: 'Phoenix',
    tags: ['周会', 'Q1'],
    classified: true,
  })
  const moved = exportMinutes({ root, id: '20260105-090000', dir })
  assert.equal(moved.moved, true, 'the previous copy was found by its meeting id and removed')
  assert.ok(moved.path.startsWith(join(dir, 'Phoenix')), 'the copy follows the project')
  assert.ok(
    readdirSync(join(dir, UNCATEGORIZED)).every(name => !name.includes('一月周会')),
    'the catch-all folder no longer holds it',
  )
  assert.match(readFileSync(moved.path, 'utf8'), /^tags: \["周会", "Q1"\]$/m)
  assert.match(readFileSync(moved.path, 'utf8'), /^project: "Phoenix"$/m)
  // The copy stands alone: the archive title heads it, page anchors become plain
  // times, and the dialogue follows the minutes.
  const note = readFileSync(moved.path, 'utf8')
  assert.ok(note.includes('\n# 一月周会\n'), 'the archive title replaces the minutes heading')
  assert.ok(note.includes('决定：上线 12:33') && !note.includes('](#'), 'citation anchors become plain times')
  assert.ok(
    note.includes('## 对话记录\n\n**[0:00] 说话人** 一'),
    'the dialogue follows the minutes, labelled like the page',
  )

  // Two-track captions with speakers follow the meeting-wide numbering the page
  // and the meeting export use: mic speaker 1, remote speakers 2 and 3, mic speaker 2.
  mkdirSync(join(root, '20260108-120000'), { recursive: true })
  writeFileSync(
    join(root, '20260108-120000', MEETING_FILES.meta),
    JSON.stringify({ startedAt: '2026-01-08T12:00:00.000Z', durationSeconds: 1255 }),
  )
  writeFileSync(
    join(root, '20260108-120000', MEETING_FILES.transcript),
    [
      { id: 's0001', seq: 1, t0: 0, t1: 2, text: '大家好', lang: 'zh', at: 1, source: 'mic', speaker: 1 },
      { id: 's0002', seq: 2, t0: 3, t1: 5, text: '我先说', lang: 'zh', at: 2, source: 'remote', speaker: 1 },
      { id: 's0003', seq: 3, t0: 6, t1: 8, text: '我补充', lang: 'zh', at: 3, source: 'remote', speaker: 2 },
      { id: 's0004', seq: 4, t0: 9, t1: 11, text: '好的', lang: 'zh', at: 4, source: 'mic', speaker: 2 },
    ]
      .map(caption => JSON.stringify(caption))
      .join('\n') + '\n',
  )
  writeFileSync(join(root, '20260108-120000', MEETING_FILES.minutes), '# 双轨纪要\n')
  const tracked = readFileSync(exportMinutes({ root, id: '20260108-120000', dir }).path, 'utf8')
  assert.ok(
    tracked.includes('**[0:00] 说话人 1** 大家好') &&
      tracked.includes('**[0:03] 说话人 2** 我先说') &&
      tracked.includes('**[0:06] 说话人 3** 我补充') &&
      tracked.includes('**[0:09] 说话人 4** 好的'),
    'the dialogue in the notes copy uses the meeting-wide speaker numbers',
  )

  // An import names its file in the front matter.
  writeFileSync(
    join(root, '20260105-090000', MEETING_FILES.meta),
    JSON.stringify({ startedAt: '2026-01-05T09:00:00.000Z', importedFrom: 'memo.mp3' }),
  )
  assert.match(readFileSync(exportMinutes({ root, id: '20260105-090000', dir }).path, 'utf8'), /^source: "memo.mp3"$/m)

  // Unsafe characters never reach the filesystem.
  writeMeetingInfo(root, '20260105-090000', { project: 'a/b:c?', title: 't|u<v>' })
  const safe = exportMinutes({ root, id: '20260105-090000', dir })
  assert.ok(
    !safe.path.includes('/') || !/[<>|?*:]/.test(safe.path.split('/').pop()),
    'the file name has no path separators or reserved characters',
  )
  assert.ok(existsSync(join(dir, 'a b c')), 'the project folder is sanitised')

  // ── exportAll: every meeting with minutes, or only the ids asked for ──
  make('20260107-110000', {
    startedAt: '2026-01-07T11:00:00.000Z',
    minutes: '# 复盘\n',
    info: { title: '二月复盘', project: 'Phoenix' },
  })
  const all = exportAllMinutes({ root, dir, listIds: () => ['20260105-090000', '20260106-100000', '20260107-110000'] })
  assert.deepEqual(all.exported.map(item => item.id).sort(), ['20260105-090000', '20260107-110000'])
  assert.deepEqual(all.skipped, ['20260106-100000'], 'a meeting without minutes is skipped, not an error')
  const some = exportAllMinutes({ root, dir, ids: ['20260107-110000'], listIds: () => [] })
  assert.deepEqual(
    some.exported.map(item => item.id),
    ['20260107-110000'],
  )

  // ── the classifier's patch: bounded, and never over a title the user typed ──
  const answer = {
    title: '  Qwen3 接入方案讨论  ',
    project: 'dsh-meeting',
    tags: ['技术', 42, ' 规划 ', '', 'x'.repeat(40), 'a', 'b'],
  }
  assert.deepEqual(classifyPatch({ id: 'm1', info: {} }, answer), {
    id: 'm1',
    classified: true,
    title: 'Qwen3 接入方案讨论',
    project: 'dsh-meeting',
    tags: ['技术', '规划', 'x'.repeat(20), 'a'],
  })
  const kept = classifyPatch({ id: 'm1', info: { title: '我的标题', project: '已有项目' } }, answer)
  assert.equal('title' in kept, false, 'a typed title is kept')
  assert.equal('project' in kept, false, 'a typed project is kept')
  assert.equal(kept.classified, true)
  assert.equal(
    'tags' in classifyPatch({ id: 'm1', info: {} }, {}),
    false,
    'a reply without tags leaves the existing ones untouched',
  )

  const prompt = classifyPrompt('我：大家好\n对方：开始吧', ['Phoenix', '内部'], 'zh')
  assert.ok(prompt.includes('Phoenix、内部'), 'known projects are offered for reuse')
  assert.ok(prompt.includes('我：大家好'), 'the dialogue is in the prompt')
  assert.ok(prompt.includes('"title"'), 'the JSON shape is spelled out')
  assert.ok(classifyPrompt('x', [], 'ja').includes('JSON'), 'every language asks for JSON')

  console.log('minutes export and classification: all checks passed')
} finally {
  rmSync(root, { recursive: true, force: true })
  rmSync(dir, { recursive: true, force: true })
}
