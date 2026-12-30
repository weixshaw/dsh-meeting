/** Minutes request/result handshake owned by a standalone service. */
import assert from 'node:assert/strict'
import { sep } from 'node:path'
import { createMinutesService } from '../engine/minutes-state.js'

const service = createMinutesService()
assert.deepEqual(service.view(), {
  request: 0,
  requestDir: null,
  generating: false,
  error: null,
  cancelling: false,
  progress: null,
})
assert.equal(service.isGenerating(), false)

assert.equal(service.setGenerating(true), true)
assert.equal(service.isGenerating(), true)
assert.equal(service.view().generating, true)
assert.equal(service.setGenerating(false), false)
assert.equal(service.view().generating, false)

const dir = `${sep}meetings${sep}20260101-000000`
const reCut = `${dir}${sep}recut`
assert.equal(service.request(dir), 1)
assert.equal(service.view().request, 1)
assert.equal(service.view().requestDir, dir)
assert.equal(service.view().generating, true, 'accepting a request immediately marks it busy')
assert.equal(service.view().error, null)
assert.equal(service.request(reCut), 2)
assert.equal(service.view().request, 2)
assert.equal(service.view().requestDir, reCut)

// A stale answer for another directory must not clear the pending target.
service.recordGenerated({ dir, currentDir: dir })
assert.equal(service.view().requestDir, reCut)
// The answer for the named target consumes it.
service.recordGenerated({ dir: reCut, currentDir: dir })
assert.equal(service.view().requestDir, null)
assert.equal(service.view().generating, false, 'the answered request ends the busy state')

const before = Date.now()
service.recordGenerated({ dir: reCut, currentDir: dir, error: 'x'.repeat(500) })
const failure = service.view().error
assert.equal(failure.dir, reCut)
assert.equal(failure.message.length, 300, 'stored error text is bounded')
assert.equal(failure.message, 'x'.repeat(300))
assert.ok(failure.at >= before && failure.at <= Date.now())
assert.equal(service.view().generating, false)

// A success clears only the error belonging to the same directory.
service.recordGenerated({ dir, currentDir: dir })
assert.equal(service.view().error.dir, reCut)
service.recordGenerated({ dir: reCut, currentDir: dir })
assert.equal(service.view().error, null)

// An unnamed failure is scoped to the current meeting.
service.recordGenerated({ error: 'no-target', currentDir: dir })
assert.equal(service.view().error.dir, dir)
service.recordGenerated({ dir, currentDir: dir })
assert.equal(service.view().error, null)

// A new request supersedes any prior failure.
service.recordGenerated({ dir, currentDir: dir, error: 'old failure' })
service.request(reCut)
assert.equal(service.view().error, null)
assert.equal(service.view().requestDir, reCut)

// Deleting a meeting clears request/error state only when it lies under it.
service.request(reCut)
service.recordGenerated({ dir, currentDir: dir, error: 'failed' })
service.forgetMeeting(`${sep}meetings${sep}20260101-000001`)
assert.equal(service.view().requestDir, reCut)
assert.equal(service.view().error.dir, dir)
service.forgetMeeting(dir)
assert.equal(service.view().requestDir, null)
assert.equal(service.view().error, null)

// Cancellation clears only after the host unwinds; progress stays bounded.
service.request(dir)
assert.equal(service.requestCancel(), true)
assert.equal(service.view().cancelling, true)
assert.equal(service.isGenerating(), true, 'cancel waits for the host to unwind')
assert.deepEqual(service.setProgress({ stage: 'draft', done: 1, total: 3 }), { stage: 'draft', done: 1, total: 3 })
assert.deepEqual(service.view().progress, { stage: 'draft', done: 1, total: 3 })
assert.equal(service.setProgress({ stage: 'verify', done: 9, total: 2 }).done, 2, 'progress is bounded')
service.recordGenerated({ dir, currentDir: dir, cancelled: true })
assert.equal(service.view().generating, false)
assert.equal(service.view().cancelling, false)
assert.equal(service.view().progress, null)
assert.equal(service.view().error, null)
assert.equal(service.requestCancel(), false, 'cancelling an idle service is a no-op')
assert.equal(service.setProgress({ stage: 'draft', done: 1, total: 1 }), null)

// Separate runtimes do not share handshake state.
const another = createMinutesService()
assert.equal(another.view().request, 0)
assert.equal(another.view().requestDir, null)
another.request(reCut)
assert.equal(service.view().requestDir, null)

console.log('minutes service state: request, generating and error handshake passed')
