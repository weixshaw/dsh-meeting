/** The loose JSON reader for long structured replies (minutes, classification). */
import assert from 'node:assert/strict'
import { parseJsonReply } from '../host/llm.js'

assert.deepEqual(parseJsonReply('{"a": 1}'), { a: 1 })
assert.deepEqual(parseJsonReply('{"a": 1,}'), { a: 1 }, 'trailing commas are forgiven')
assert.deepEqual(
  parseJsonReply('{"a": [1,2], "b": {"c": "x", "d": "cut off here'),
  { a: [1, 2], b: { c: 'x' } },
  'a reply cut mid-string keeps every complete member',
)
assert.deepEqual(parseJsonReply('{"a": [1, 2, 3'), { a: [1, 2] }, 'an array cut mid-list keeps its complete items')
assert.deepEqual(parseJsonReply('{"a": 1, "b":'), { a: 1 }, 'a key without its value is dropped')
assert.deepEqual(
  parseJsonReply('{"title": "ok", "summary": [{"text": "complete"}, {"text": "half'),
  { title: 'ok', summary: [{ text: 'complete' }] },
  'nested members survive',
)
assert.deepEqual(
  parseJsonReply('{"a": "quote \\" inside", "b": 2}'),
  { a: 'quote " inside', b: 2 },
  'escaped quotes do not confuse the string tracking',
)
assert.equal(parseJsonReply('no json here'), undefined)
assert.equal(parseJsonReply('[1,2]'), undefined, 'only objects are accepted')
assert.deepEqual(
  parseJsonReply('{"a": "x", "b": [1, {"c": "y"'),
  { a: 'x', b: [1] },
  'a nested object cut before its first complete member is dropped whole',
)

assert.deepEqual(
  parseJsonReply('{"verdicts":[{"claimId":"c001","reason":"他说"你好"，继续","status":"supported"}]}'),
  { verdicts: [{ claimId: 'c001', reason: '他说"你好"，继续', status: 'supported' }] },
  'unescaped inner quotes are repaired',
)
assert.deepEqual(
  parseJsonReply('{"verdicts":[{"claimId":"c001","reason":"line one\nline two","status":"supported"}]}'),
  { verdicts: [{ claimId: 'c001', reason: 'line one\nline two', status: 'supported' }] },
  'literal newlines inside a string are repaired',
)
assert.equal(parseJsonReply('{"a": ]broken'), undefined, 'hopeless input still returns undefined')

console.log('llm json: all checks passed')
