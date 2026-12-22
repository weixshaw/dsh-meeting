/** Segmented dialogue: a long turn is shown as readable paragraphs, one per recognised segment. */
import assert from 'node:assert/strict'
import { splitParagraphs, turnParagraphs } from '../src/client/paragraphs.js'

assert.deepEqual(splitParagraphs(''), [], 'nothing in, nothing out')
assert.deepEqual(splitParagraphs('一句话。'), ['一句话。'])

// Short sentences are grouped until the paragraph reaches about `min` characters.
assert.deepEqual(splitParagraphs('第一句话不长。第二句话也不长。第三句话来了。第四句。', { min: 12, max: 24 }), [
  '第一句话不长。第二句话也不长。',
  '第三句话来了。第四句。',
])

// A long run with no punctuation at all is still broken into bounded paragraphs.
const run = '一二三四五六七八九十'.repeat(60) // 600 characters
const pieces = splitParagraphs(run)
assert.ok(pieces.length >= 3, 'an unpunctuated run is broken into several paragraphs')
assert.ok(
  pieces.every(piece => piece.length <= 170),
  'no paragraph runs past the bound',
)
assert.equal(pieces.join(''), run, 'nothing is lost in the break')

// A comma is the preferred break when one sits near the bound.
const withCommas = splitParagraphs(`${'甲'.repeat(100)}，${'乙'.repeat(300)}`)
assert.equal(withCommas.length, 3)
assert.ok(withCommas[0].endsWith('，'), 'the break lands after a comma when there is one')
assert.equal(withCommas.join(''), `${'甲'.repeat(100)}，${'乙'.repeat(300)}`, 'the commas are kept')

// Per-caption paragraphs: each recognised segment is a paragraph that knows its caption and time.
const captionA = { id: 's0001', t0: 0, t1: 5, text: '第一段话。第二句话。', source: 'remote' }
const captionB = { id: 's0002', t0: 6, t1: 12, text: '接着说的另一段。', source: 'remote' }
const map = new Map([
  ['s0001', captionA],
  ['s0002', captionB],
])
const turn = {
  captionIds: ['s0001', 's0002'],
  t0: 0,
  t1: 12,
  source: 'remote',
  text: '第一段话。第二句话。接着说的另一段。',
}
const paragraphs = turnParagraphs(turn, map)
assert.deepEqual(
  paragraphs.map(p => p.text),
  ['第一段话。第二句话。', '接着说的另一段。'],
  'captions become paragraphs; a caption that fits stays whole',
)
assert.deepEqual(
  paragraphs.map(p => [p.captionId, p.t0, p.first]),
  [
    ['s0001', 0, true],
    ['s0002', 6, true],
  ],
  'a paragraph starting a caption carries its id and time',
)

// A caption that is itself long is split by sentence; only its first piece starts the caption.
const longCaption = { id: 's0003', t0: 20, t1: 40, text: '很长的一句。'.repeat(20), source: 'mic' }
const longTurn = { captionIds: ['s0003'], t0: 20, t1: 40, source: 'mic', text: longCaption.text }
const longParagraphs = turnParagraphs(longTurn, new Map([['s0003', longCaption]]))
assert.ok(longParagraphs.length > 1, 'a long caption is split at sentence ends')
assert.equal(longParagraphs[0].first, true)
assert.ok(
  longParagraphs.slice(1).every(piece => piece.first === false && piece.captionId === 's0003'),
  'later pieces keep the caption but do not start it',
)

// No caption texts to go by: the turn's own merged text is split instead.
const fallback = turnParagraphs(turn, new Map())
assert.ok(fallback.length >= 1 && fallback[0].captionId === 's0001', 'without captions the first id is kept')
assert.equal(fallback[0].text, turn.text)

console.log('paragraphs: all checks passed')
