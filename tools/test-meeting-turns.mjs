/**
 * Speaker turns: how captions become the dialogue a reader follows.
 *
 *   node tools/test-meeting-turns.mjs
 */
import assert from 'node:assert/strict'
import {
  buildTurns,
  joinTexts,
  numberedSources,
  speakerOf,
  turnLabel,
  TURN_GAP_SECONDS,
} from '../engine/meeting-turns.js'
import { speakerOrdinals } from '../lib/speaker-labels.js'

const caption = (id, t0, t1, text, extra = {}) => ({ id, t0, t1, text, ...extra })

// ── who said it ──
assert.deepEqual(speakerOf({ source: 'mic', text: 'x' }), { key: 'mic|', speaker: null, name: null, source: 'mic' })
assert.deepEqual(speakerOf({ source: 'remote', speaker: 2, speakerName: ' 李四 ' }), {
  key: 'remote|2',
  speaker: '2',
  name: '李四',
  source: 'remote',
})
assert.equal(speakerOf({ speaker: 1 }).source, null, 'a legacy single-track caption has no source')
// The same local number on two tracks is two people.
assert.notEqual(speakerOf({ source: 'mic', speaker: 1 }).key, speakerOf({ source: 'remote', speaker: 1 }).key)

// ── text joining ──
assert.equal(joinTexts(['今天 讨论', '的方案。']), '今天讨论的方案。', 'CJK closes up')
assert.equal(joinTexts(['Hello', 'world']), 'Hello world', 'Latin keeps its spaces')
assert.equal(joinTexts(['Qwen3 语音', '识别']), 'Qwen3 语音识别', 'a Latin word before CJK keeps one space')
assert.equal(joinTexts(['a', '', '  ', 'b']), 'a b', 'blank pieces vanish')

// ── grouping ──
assert.deepEqual(buildTurns([]), [])
const captions = [
  caption('s0001', 0, 2, '大家好', { source: 'mic' }),
  caption('s0002', 2.5, 5, '今天讨论方案', { source: 'mic' }),
  // The other side interrupts: a new turn even though the gap is tiny.
  caption('s0003', 5.2, 7, '我先补充一点', { source: 'remote', speaker: 1, speakerName: '李四' }),
  caption('s0004', 7.5, 9, '预算那边没问题', { source: 'remote', speaker: 1, speakerName: '李四' }),
  caption('s0005', 9.5, 11, '好，那我继续', { source: 'mic' }),
  // The same speaker after a long silence is a new turn.
  caption('s0006', 11 + TURN_GAP_SECONDS + 5, 11 + TURN_GAP_SECONDS + 7, '最后一句', { source: 'mic' }),
]
const turns = buildTurns(captions)
assert.equal(turns.length, 4)
assert.deepEqual(
  turns.map(turn => [turn.id, turn.name ?? turn.source, turn.count, turn.text]),
  [
    ['t0001', 'mic', 2, '大家好今天讨论方案'],
    ['t0002', '李四', 2, '我先补充一点预算那边没问题'],
    ['t0003', 'mic', 1, '好，那我继续'],
    ['t0004', 'mic', 1, '最后一句'],
  ],
)
assert.equal(turns[0].t0, 0)
assert.equal(turns[0].t1, 5)
assert.deepEqual(turns[0].captionIds, ['s0001', 's0002'])
assert.equal('key' in turns[0], false, 'the grouping key stays internal')
assert.deepEqual(turns[0].translations, {})

// A gap at exactly the limit still joins; one second more does not.
assert.equal(buildTurns([caption('a', 0, 1, '一'), caption('b', 1 + TURN_GAP_SECONDS, 2, '二')]).length, 1)
assert.equal(buildTurns([caption('a', 0, 1, '一'), caption('b', 2 + TURN_GAP_SECONDS, 3, '二')]).length, 2)
assert.equal(buildTurns([caption('a', 0, 1, '一'), caption('b', 10, 11, '二')], { maxGapSeconds: 5 }).length, 2)

// Before separation a single-track meeting is one anonymous speaker, but a
// two-track one still reads as a dialogue by track.
assert.equal(buildTurns([caption('a', 0, 1, '一'), caption('b', 2, 3, '二')]).length, 1)
assert.equal(
  buildTurns([caption('a', 0, 1, '一', { source: 'mic' }), caption('b', 2, 3, '二', { source: 'remote' })]).length,
  2,
)

// Translations follow their turn; an accepted AI revision is the text shown.
const translated = buildTurns([
  caption('a', 0, 1, '原文', { source: 'mic', ai: { text: '修正' }, translations: { zh: '译一', en: ' ' } }),
  caption('b', 1.5, 2, '第二句', { source: 'mic', translations: { zh: '译二' } }),
])
assert.equal(translated[0].text, '修正第二句')
assert.deepEqual(translated[0].translations, { zh: '译一译二' })
assert.equal(translated[0].count, 2)

// Empty text never opens a turn.
assert.deepEqual(
  buildTurns([caption('a', 0, 1, '   '), caption('b', 1, 2, '一')]).map(turn => turn.text),
  ['一'],
)

// Display labels number people globally, even when the same local number exists on both tracks.
const crossTrackTurns = buildTurns([
  caption('a', 0, 1, 'remote one', { source: 'remote', speaker: 1 }),
  caption('b', 2, 3, 'mic one', { source: 'mic', speaker: 1 }),
  caption('c', 4, 5, 'mic two', { source: 'mic', speaker: 2 }),
  caption('d', 6, 7, 'named', { source: 'mic', speaker: 1, speakerName: 'Alice' }),
  caption('e', 8, 9, 'unseparated remote', { source: 'remote' }),
])
const labels = crossTrackTurns.map(turn =>
  turnLabel(turn, numberedSources(crossTrackTurns), { speakerNumbers: speakerOrdinals(crossTrackTurns) }),
)
assert.deepEqual(
  labels,
  ['说话人 1', '说话人 2', '说话人 3', 'Alice', '说话人 4'],
  'global numbers follow first appearance, names win, and tracks are not prefixes',
)

console.log('meeting turns: all checks passed')
