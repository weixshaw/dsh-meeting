/** Which capture tracks a meeting sends: microphone, system audio, or both. */
import assert from 'node:assert/strict'
import { captureSources } from '../src/client/sources.js'

const both = captureSources({ micEnabled: true, remoteMeeting: true, remoteReady: true })
assert.deepEqual(both.sources, ['mic', 'remote'], 'both sources: microphone first, then system audio')
assert.equal(both.channels, 2)
assert.equal(both.trackQuery, '?tracks=mic,remote')
assert.equal(both.mic, true)
assert.equal(both.remote, true)

const micOnly = captureSources({ micEnabled: true, remoteMeeting: false, remoteReady: true })
assert.deepEqual(micOnly.sources, ['mic'])
assert.equal(micOnly.trackQuery, '?tracks=mic')

// Internal recording only: the microphone is off, so it is neither a track nor opened.
const internalOnly = captureSources({ micEnabled: false, remoteMeeting: true, remoteReady: true })
assert.deepEqual(internalOnly.sources, ['remote'])
assert.equal(internalOnly.channels, 1)
assert.equal(internalOnly.trackQuery, '?tracks=remote')
assert.equal(internalOnly.mic, false)
assert.equal(internalOnly.remote, true)

// A not-yet-ready helper is not a source; microphone off then leaves nothing.
const helperStarting = captureSources({ micEnabled: false, remoteMeeting: true, remoteReady: false })
assert.deepEqual(helperStarting.sources, [])
assert.equal(helperStarting.trackQuery, '')
assert.equal(helperStarting.remote, false)

const nothing = captureSources({ micEnabled: false, remoteMeeting: false, remoteReady: true })
assert.deepEqual(nothing.sources, [], 'no source at all is reported as empty for the start guard')
assert.equal(nothing.trackQuery, '')

// Missing fields behave as the defaults: microphone on, system audio off.
const defaults = captureSources({})
assert.deepEqual(defaults.sources, ['mic'])

console.log('capture sources: all checks passed')
