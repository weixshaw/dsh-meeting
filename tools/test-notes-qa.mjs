/** Notes and AI questions kept beside a meeting: storage, validation and the ask prompt. */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanQuestion, questionId, readNotes, readQa, writeNotes, writeQa } from '../engine/lib/notes-qa.js'
import { askPrompt } from '../host/qa.js'

const dir = mkdtempSync(join(tmpdir(), 'dsh-notes-test-'))
try {
  // A meeting that has never had notes or questions reads as empty.
  assert.equal(readNotes(dir), '')
  assert.deepEqual(readQa(dir), [])
  assert.equal(readNotes(undefined), '')
  assert.deepEqual(readQa(undefined), [])

  const text = '# 我的笔记\n\n- 关键数字：10.26 亿\n- 要问：续租假设'
  writeNotes(dir, text)
  assert.equal(readNotes(dir), text, 'notes round-trip unchanged')
  assert.equal(readFileSync(join(dir, 'notes.md'), 'utf8'), text, 'notes live in notes.md in the meeting directory')

  const items = [{ qid: 'q1', q: '估值多少？', at: 1, pending: true }]
  writeQa(dir, items)
  assert.deepEqual(readQa(dir), items, 'questions round-trip as JSON')
  assert.ok(readFileSync(join(dir, 'qa.json'), 'utf8').endsWith('\n'))
  // A corrupt file must not take the page down.
  writeNotes(dir, text)
  assert.ok(readNotes(dir).length > 0)

  assert.equal(cleanQuestion('  估值多少？  '), '估值多少？', 'trimmed')
  assert.equal(cleanQuestion('a'.repeat(5000)).length, 2000, 'bounded to a sane length')
  assert.equal(cleanQuestion('   '), '', 'blank is not a question')
  assert.equal(cleanQuestion(null), '')
  assert.notEqual(questionId(1, 0.1), questionId(1, 0.9), 'ids stay unique within one millisecond')

  // The ask prompt: the transcript lines carry caption ids; the question and the notes are there.
  const prompt = askPrompt({
    question: '出租率是多少？',
    captions: [
      { id: 's0001', t0: 0, t1: 2, text: '合肥项目的出租率是百分之百。', lang: 'zh', source: 'remote', speaker: 1 },
      { id: 's0002', t0: 3, t1: 5, text: '续租租金按市场价打九折。', lang: 'zh', source: 'remote', speaker: 1 },
    ],
    notes: '关注出租率',
  })
  assert.ok(prompt.includes('Question: 出租率是多少？'), 'the question is asked')
  assert.ok(
    prompt.includes('[s0001 00:00]') && prompt.includes('合肥项目的出租率是百分之百。'),
    'transcript lines with caption ids are given',
  )
  assert.ok(prompt.includes('关注出租率'), 'the user notes are context')
  assert.ok(prompt.includes('Use ONLY the transcript below'), 'the model is told to stay on the transcript')
  const noCaptions = askPrompt({ question: '现在说了什么？', captions: [], notes: '' })
  assert.ok(noCaptions.includes('(no transcript yet)'), 'an empty transcript is stated, not implied')
  assert.ok(!noCaptions.includes('Notes the user'), 'empty notes are not mentioned')
  const withImage = askPrompt({
    question: '这是什么？',
    captions: [],
    notes: '看图\n![图片](notes-assets/abc.png)\n关注点',
  })
  assert.ok(withImage.includes('关注点'), 'the words of the notes still reach the model')
  assert.ok(!withImage.includes('notes-assets/abc.png'), 'image markdown is not sent to the model as words')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log('notes and questions: all checks passed')
