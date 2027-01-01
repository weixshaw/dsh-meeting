/**
 * The host's time scale: production delays are unchanged, a test fraction
 * shrinks every fixed delay with its ratios intact, and a stray value can only
 * make things faster, never slower or zero.
 *
 *   node tools/test-clock.mjs
 */
import assert from 'node:assert/strict'
import { scaled } from '../host/clock.js'
import { backoff } from '../host/util.js'

delete process.env.DSH_MEETING_TIME_SCALE
assert.equal(scaled(4000), 4000, 'no scale is production speed')
assert.equal(scaled(1), 1)
assert.equal(backoff(2, { base: 4000, cap: 30000 }), 8000)

process.env.DSH_MEETING_TIME_SCALE = '0.05'
assert.equal(scaled(4000), 200)
assert.equal(scaled(2000), 100)
assert.equal(scaled(7), 1, 'a delay never rounds below one millisecond')
assert.equal(backoff(1, { base: 4000, cap: 30000 }), 200, 'the retry ladder keeps its shape at the smaller scale')
assert.equal(backoff(2, { base: 4000, cap: 30000 }), 400)
assert.equal(backoff(6, { base: 4000, cap: 30000 }), 1500, 'and so does the cap')

for (const value of ['0', '-1', 'nan', '', '2', '10']) {
  process.env.DSH_MEETING_TIME_SCALE = value
  const expected = Number(value) > 1 ? 1 : Number(value) > 0 && Number.isFinite(Number(value)) ? Number(value) : 1
  assert.equal(scaled(1000), Math.round(1000 * expected), `${JSON.stringify(value)} scales to ${expected}`)
}
delete process.env.DSH_MEETING_TIME_SCALE

console.log('host clock: the time scale shrinks delays with their ratios and never grows them')
