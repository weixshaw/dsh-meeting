/**
 * Playback transport: starts on the gesture, reads adjacent windows, pauses in
 * memory, resumes the same recording and reports every failure to the page.
 *
 *   node tools/test-playback.mjs
 */
import assert from 'node:assert/strict'
import { captionAtTime, createPlayback, PLAYBACK_RATES } from '../src/client/playback.js'

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
const contexts = []
const audioRequests = []
let failNext = false
let trackMissing = false
let gate = null
const context = () => {
  const c = {
    currentTime: 0,
    destination: {},
    state: 'suspended',
    closed: 0,
    resumed: 0,
    nodes: [],
    async resume() {
      this.state = 'running'
      this.resumed++
    },
    async close() {
      this.state = 'closed'
      this.closed++
    },
    createBufferSource() {
      const node = {
        playbackRate: { value: 1 },
        connected: null,
        started: false,
        stopped: 0,
        endEvent: null,
        connect(target) {
          this.connected = target
        },
        start() {
          this.started = true
        },
        stop() {
          this.stopped++
        },
        finish() {
          const end = this.onended
          this.onended = null
          return end?.()
        },
      }
      this.nodes.push(node)
      return node
    },
    async decodeAudioData(data) {
      if (data.byteLength <= 44) throw new Error('decode-empty')
      return { duration: (data.byteLength - 44) / 32000 }
    },
  }
  contexts.push(c)
  return c
}
const request = async (path, init = {}) => {
  audioRequests.push({ path, init })
  if (gate) await gate
  if (failNext) {
    failNext = false
    return { ok: false, status: 500 }
  }
  if (path.includes('source=mic') && trackMissing) return { ok: false, status: 404 }
  const query = new URLSearchParams(path.split('?')[1])
  const t0 = Number(query.get('t0')),
    t1 = Number(query.get('t1'))
  if (t1 > 45)
    return {
      ok: true,
      status: 200,
      async arrayBuffer() {
        return new ArrayBuffer(44 + 15 * 32000)
      },
    }
  return {
    ok: true,
    status: 200,
    async arrayBuffer() {
      return new ArrayBuffer(44 + Math.max(0, t1 - t0) * 32000)
    },
  }
}
let updates = [],
  failures = []
const notify = state => updates.push(state)
const failed = reason => failures.push(reason)
const player = createPlayback(request, notify, failed, context)
const settle = async () => {
  await new Promise(resolve => setTimeout(resolve, 0))
  await flush()
}

// One caption: explicit bounds, source track, and speed changes in place.
await player.start('20261224-011429', { id: 's0001', t0: 3, t1: 30, source: 'mic' })
assert.equal(contexts.length, 1, 'the audio context is created inside the click')
assert.ok(audioRequests[0].path.includes('t0=2.5&t1=30.5&exact=1&source=mic'))
assert.equal(audioRequests[0].init.signal.aborted, false)
await settle()
assert.equal(contexts[0].resumed, 1)
assert.equal(contexts[0].nodes[0].started, true)
assert.equal(contexts[0].nodes[0].connected, contexts[0].destination)
assert.equal(updates.at(-1).playingId, 's0001')
contexts[0].currentTime = 1
assert.equal(player.position(), 3.5, 'position follows elapsed playback time, not audio clock time')
player.cycleRate()
assert.equal(contexts[0].nodes[0].playbackRate.value, 1.25)
contexts[0].currentTime = 2
assert.equal(player.position(), 4.75, 'speed changes do not jump the reading position')
await player.start('20261224-011429', { id: 's0001', t0: 3, t1: 30, source: 'mic' })
assert.equal(updates.at(-1).active, false)
assert.equal(contexts[0].nodes[0].stopped, 1, 'clicking the playing line stops it')
assert.equal(contexts[0].closed, 1)
assert.equal(failures.length, 0)
assert.deepEqual(PLAYBACK_RATES, [1, 1.25, 1.5, 1.75, 2])
const cycled = []
for (let i = 0; i < 4; i++) {
  player.cycleRate()
  cycled.push(updates.at(-1).rate)
}
assert.deepEqual(cycled, [1.5, 1.75, 2, 1], 'five speeds cycle back to normal')

// Player bar: pause remembers the cursor. Resuming starts a fresh window there.
await player.start('20261224-011429', null)
await settle()
assert.ok(audioRequests.at(-2).path.includes('t0=0&t1=30&exact=1'))
assert.ok(audioRequests.at(-1).path.includes('t0=30&t1=60&exact=1'), 'the player prefetches its next window')
assert.equal(audioRequests.at(-1).path.includes('source='), false)
contexts.at(-1).currentTime = 4.25
await player.start('20261224-011429', null)
assert.equal(updates.at(-1).active, false)
assert.ok(Math.abs(player.position() - 4.25) < 0.001, 'pause keeps the position')
await player.start('20261224-011429', null)
await settle()
assert.ok(audioRequests.slice(-2).some(r => r.path.includes('t0=4.25&t1=34.25&exact=1')))
assert.equal(contexts.at(-1).nodes[0].started, true, 'resume starts from the saved position')
player.stop(true)
assert.equal(player.position(), 0, 'stop resets the cursor')

// Continuous playback: the next 30-second window is already decoded at the join.
const continuousStart = audioRequests.length
await player.start('20261224-011429', null)
await settle()
const firstContext = contexts.at(-1)
assert.equal(audioRequests.length, continuousStart + 2)
const firstNode = firstContext.nodes[0]
assert.equal(audioRequests.at(-2).path, '/meetings/20261224-011429/clip?t0=0&t1=30&exact=1')
assert.ok(audioRequests.at(-1).path.includes('t0=30&t1=60&exact=1'), 'the next window prefetches')
firstContext.currentTime = 30
firstNode.finish()
await settle()
assert.equal(firstContext.nodes[1].started, true)
assert.equal(firstContext.nodes.length, 2)
assert.equal(updates.at(-1).playingId, null, 'continuous playback does not mark a random caption')
firstContext.currentTime = 45
firstContext.nodes[1].playbackRate.value = 1
assert.equal(player.position(), 45)
firstContext.nodes[1].finish()
await settle()
assert.equal(updates.at(-1).active, false, 'stop at the real end of a short recording')
assert.equal(firstContext.closed, 1)

// Text clicks continue into the following captions while the timestamp button still试听 one line.
const continuedFrom = audioRequests.length
const continuingCaptions = [
  { id: 's0001', t0: 3, t1: 4, source: 'mic' },
  { id: 's0002', t0: 5, t1: 7, source: 'remote' },
  { id: 's0003', t0: 31, t1: 33, source: 'remote' },
]
await player.start('20261224-011429', { id: 's0001', t0: 3, t1: 10, source: 'mic' }, continuingCaptions, {
  continuing: true,
  restart: true,
})
await settle()
const continuingContext = contexts.at(-1)
assert.equal(updates.at(-1).playingId, 's0001')
continuingContext.currentTime = 2.5
await new Promise(resolve => setTimeout(resolve, 280))
assert.equal(updates.at(-1).playingId, 's0002', 'the highlight follows continuous playback across captions')
assert.equal(
  audioRequests[continuedFrom].path,
  '/meetings/20261224-011429/clip?t0=2.5&t1=32.5&exact=1',
  'continuing playback reads the mixed recording so the other track stays audible',
)
assert.equal(continuingContext.nodes[0].started, true)
continuingContext.currentTime = 30
continuingContext.nodes[0].finish()
await settle()
assert.equal(continuingContext.nodes.length, 2, 'a continuous text click decodes the next window')
assert.equal(continuingContext.nodes[1].started, true, 'the next window starts after the clicked caption has ended')
assert.equal(
  audioRequests[continuedFrom + 1].path,
  '/meetings/20261224-011429/clip?t0=32.5&t1=62.5&exact=1',
  'the window after a mic-to-remote handover still carries both tracks',
)
player.stop()

// Pausing during authentication cancels the late response; it never starts audio.
let release
gate = new Promise(resolve => {
  release = resolve
})
const pending = player.start('20261224-011429', null)
const pendingContext = contexts.at(-1)
player.stop(false)
release()
await pending
await settle()
gate = null
assert.equal(pendingContext.closed, 1)
assert.equal(pendingContext.nodes.length, 0)
assert.equal(audioRequests.at(-1).init.signal.aborted, true)

trackMissing = true
await player.start('20261224-011429', { id: 's0002', t0: 2, t1: 3, source: 'mic' })
await settle()
assert.ok(audioRequests.at(-2).path.includes('source=mic'))
assert.equal(
  audioRequests.at(-1).path.includes('source='),
  false,
  'a legacy meeting without source tracks falls back to its mix',
)
assert.equal(contexts.at(-1).nodes[0].started, true)
player.stop()
failNext = true
await player.start('20261224-011429', null)
await settle()
assert.deepEqual(failures.at(-1), 'HTTP 500')
assert.equal(updates.at(-1).active, false)
const broken = createPlayback(request, notify, failed, () => {
  throw new Error('audio-blocked')
})
await broken.start('20261224-011429', null)
assert.equal(failures.at(-1), 'audio-blocked', 'a blocked audio context produces a visible error')
assert.equal(updates.at(-1).active, false)
// Live captions: overlapping tracks prefer the newest start; captions added during playback are visible.
let liveCaptions = [
  { id: 'old', t0: 0, t1: 40 },
  { id: 'new', t0: 5, t1: 8 },
]
const liveUpdates = []
const live = createPlayback(
  request,
  state => liveUpdates.push(state),
  failed,
  context,
  () => liveCaptions,
)
await live.start('20261224-011429', null)
await settle()
assert.equal(liveUpdates.at(-1).playingId, 'old')
const liveContext = contexts.at(-1)
liveContext.currentTime = 6
await new Promise(resolve => setTimeout(resolve, 280))
assert.equal(liveUpdates.at(-1).playingId, 'new', 'the later overlapping sentence is marked')
liveCaptions = [...liveCaptions, { id: 'arrived', t0: 29, t1: 35 }]
liveContext.currentTime = 29.5
await new Promise(resolve => setTimeout(resolve, 280))
assert.equal(liveUpdates.at(-1).playingId, 'arrived', 'an arriving caption is followed without restarting playback')
live.stop()

// Seeking: paused moves the cursor and highlight without sound; playing replaces the window in place.
const seekCaptions = [
  { id: 'a', t0: 0, t1: 3 },
  { id: 'b', t0: 3.2, t1: 6 },
  { id: 'c', t0: 10, t1: 12 },
]
assert.equal(captionAtTime(seekCaptions, 1.5), 'a')
assert.equal(captionAtTime(seekCaptions, 3.05), 'a', 'a nearby gap keeps the nearest sentence')
assert.equal(captionAtTime(seekCaptions, 9), 'c', 'a larger gap selects the nearest sentence')
assert.equal(
  captionAtTime(
    [
      { id: 'one', t0: 0, t1: 20 },
      { id: 'two', t0: 4, t1: 8 },
    ],
    5,
  ),
  'two',
  'overlapping tracks prefer the later start',
)
const seeks = []
const seeker = createPlayback(
  request,
  state => seeks.push(state),
  failed,
  context,
  () => seekCaptions,
)
await seeker.seek('20261224-011429', 1.5, seekCaptions)
assert.equal(seeks.at(-1).active, false)
assert.equal(seeks.at(-1).playingId, 'a')
assert.equal(seeks.at(-1).position, 1.5, 'paused seek does not start audio')
await seeker.seek('20261224-011429', 11, seekCaptions)
assert.equal(seeks.at(-1).playingId, 'c')
await seeker.start('20261224-011429', null, seekCaptions)
await settle()
assert.ok(audioRequests.at(-2).path.includes('t0=11&t1=41&exact=1'), 'play resumes at the dragged position')
const seekContext = contexts.at(-1)
assert.equal(seekContext.nodes[0].started, true)
assert.equal(seeks.at(-1).active, true)
assert.equal(seeks.at(-1).playingId, 'c')
const beforeSeekRequests = audioRequests.length
await seeker.seek('20261224-011429', 1.2, seekCaptions)
await settle()
assert.equal(audioRequests.length, beforeSeekRequests + 2, 'the new window and its neighbour are requested')
assert.ok(audioRequests.at(-2).path.includes('t0=1.2&t1=31.2&exact=1'))
assert.equal(seekContext.closed, 1)
assert.equal(seekContext.nodes[0].stopped, 1, 'seeking stops the previous audio node')
assert.equal(seeks.at(-1).active, true, 'seeking while playing keeps playing')
assert.equal(seeks.at(-1).playingId, 'a')
const seekingContext = contexts.at(-1)
assert.equal(seekingContext.nodes[0].started, true)
seeker.setRate(1.75)
assert.equal(seekingContext.nodes[0].playbackRate.value, 1.75)
assert.equal(seeks.at(-1).rate, 1.75)
seeker.setRate(1.25)
assert.equal(seekingContext.nodes[0].playbackRate.value, 1.25)
seeker.setRate(3)
assert.equal(seeks.at(-1).rate, 1.25, 'only the five offered speeds are accepted')
seeker.setRate(1)
seeker.stop()
assert.equal(seeks.at(-1).active, false)
assert.equal(seeks.at(-1).playingId, null)

// Pausing remembers the exact time and sentence; resuming stays paused until asked.
await seeker.seek('20261224-011429', 4.5, seekCaptions)
await seeker.start('20261224-011429', null, seekCaptions)
await settle()
const pauseContext = contexts.at(-1)
pauseContext.currentTime = 1
await seeker.start('20261224-011429', null, seekCaptions)
assert.equal(seeks.at(-1).active, false)
assert.equal(seeks.at(-1).position, 5.5, 'pause remembers the advanced cursor')
assert.equal(seeks.at(-1).playingId, 'b', 'the sentence stays highlighted while paused')
await seeker.seek('20261224-011429', 10.25, seekCaptions)
assert.equal(seeks.at(-1).active, false, 'seeking while paused does not auto-play')
assert.equal(seeks.at(-1).playingId, 'c')

console.log('playback: all assertions passed')
