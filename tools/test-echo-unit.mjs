/** Echo between the two capture tracks: the microphone hears the computer output twice. */
import assert from 'node:assert/strict'
import { echoNormalize, echoSimilarity, isEchoDuplicate } from '../engine/lib/echo.js'

// The same sentence on the remote and microphone tracks of a real meeting.
const remote = {
  source: 'remote',
  t0: 2.1,
  t1: 14.2,
  text: '然后进入正题，呃，第一呢，境内这部分呢，其实那个昨天晚上七点半，我们A股策略团队，呃，聊的比较多了啊，邱翔博士花了接近四十分钟。',
}
const micEcho = {
  source: 'mic',
  t0: 2.1,
  t1: 24.9,
  text: '然后进入正题，呃，第一呢，金雷这部分呢，那个昨天晚上七点半，我们A股策略团队，呃，聊的比较多了啊。秋江博士花了将近四十分钟，然后聊了聊，就是两个可能的破局点。',
}
const unrelated = { source: 'mic', t0: 2.1, t1: 24.9, text: '我们再看一下后面的安排，下周一之前把预算表和排期发给大家' }

assert.equal(echoNormalize('  你好，世界！ A b '), '你好世界ab', 'punctuation, symbols and spaces do not count')
assert.equal(echoSimilarity('一样的句子', '一样的句子'), 1)
assert.ok(
  echoSimilarity(remote.text, micEcho.text) > 0.7,
  'the same speech with a few recognition differences still scores high',
)
assert.ok(echoSimilarity(remote.text, unrelated.text) < 0.3, 'different words score low')

assert.equal(isEchoDuplicate(remote, micEcho), true, 'the microphone copy of a remote sentence is an echo')
assert.equal(
  isEchoDuplicate(remote, { ...micEcho, source: 'remote' }),
  false,
  'two captions from the same track are never an echo pair',
)
assert.equal(
  isEchoDuplicate(remote, { ...micEcho, t0: 60, t1: 70 }),
  false,
  'the same words at another time are not an echo',
)
assert.equal(
  isEchoDuplicate(remote, { ...micEcho, text: '好的' }),
  false,
  'a tiny utterance is too easy to match by chance',
)
assert.equal(isEchoDuplicate(remote, { ...micEcho, t0: 13.5, t1: 16 }), false, 'barely touching spans are not an echo')
assert.equal(isEchoDuplicate(remote, null), false)
assert.equal(
  isEchoDuplicate({ ...remote, source: undefined }, micEcho),
  false,
  'legacy captions without a source are left alone',
)

console.log('echo unit: all checks passed')
