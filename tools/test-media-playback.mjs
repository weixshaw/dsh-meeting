/** Native media playback: pitch stays natural at every speed and text clicks keep playing. */
import assert from 'node:assert/strict'
import { createPlayback, PLAYBACK_RATES } from '../src/client/playback.js'

const flush = async () => {
  for (let i = 0; i < 16; i++) await Promise.resolve()
}
const settle = async () => {
  await new Promise(resolve => setTimeout(resolve, 0))
  await flush()
}
const id = '20261224-120000'
const captions = [
  { id: 's0001', t0: 3, t1: 4, source: 'mic', text: 'one' },
  { id: 's0002', t0: 5, t1: 7, source: 'remote', text: 'two' },
]
const requests = []
const blobs = new WeakMap()
const urls = new Map()
const originalCreate = URL.createObjectURL
const originalRevoke = URL.revokeObjectURL
URL.createObjectURL = blob => {
  const url = `blob:test-${urls.size + 1}`
  urls.set(url, { revoked: false, duration: blobs.get(blob) ?? 0 })
  return url
}
URL.revokeObjectURL = url => {
  const item = urls.get(url)
  if (item) item.revoked = true
}
const request = async (path, init = {}) => {
  requests.push({ path, init })
  const query = new URLSearchParams(path.split('?')[1])
  const duration = Math.max(0, Math.min(30, Number(query.get('t1')) - Number(query.get('t0'))))
  const blob = new Blob([new Uint8Array(100)])
  blobs.set(blob, duration)
  return { ok: true, status: 200, blob: async () => blob }
}
const audios = []
const makeMedia = () => {
  const audio = {
    currentTime: 0,
    duration: NaN,
    readyState: 0,
    playbackRate: 1,
    preservesPitch: false,
    paused: true,
    preload: '',
    plays: 0,
    pauses: 0,
    onloadedmetadata: null,
    onerror: null,
    onended: null,
    _src: '',
    load() {},
    async play() {
      this.paused = false
      this.plays++
    },
    pause() {
      this.paused = true
      this.pauses++
    },
    removeAttribute(name) {
      if (name === 'src') this._src = ''
    },
    finish() {
      const onended = this.onended
      this.onended = null
      return onended?.()
    },
  }
  Object.defineProperty(audio, 'src', {
    get() {
      return this._src
    },
    set(value) {
      this._src = value
      this.currentTime = 0
      this.readyState = 0
      this.duration = NaN
      if (!value) return
      const meta = urls.get(value)
      void Promise.resolve().then(() => {
        if (this._src !== value) return
        this.duration = meta?.duration ?? NaN
        this.readyState = 4
        this.onloadedmetadata?.()
      })
    },
  })
  audios.push(audio)
  return audio
}
let updates = []
let failures = []
const player = createPlayback(
  request,
  state => updates.push(state),
  reason => failures.push(reason),
  undefined,
  null,
  makeMedia,
)

// Clicking text starts at the segment and keeps playing past its end.
await player.start(id, captions[0], captions, { continuing: true, restart: true })
await settle()
assert.ok(requests[0].path.includes('t0=2.5&t1=32.5&exact=1'), 'clicking text requests audio beyond the caption edge')
assert.equal(requests[0].path.includes('source='), false, 'continuous playback reads the mixed recording')
assert.equal(audios.length, 2, 'the next bounded window is prefetched as native media')
const first = audios[0]
const firstUrl = first.src
assert.equal(first.plays, 1)
assert.equal(first.playbackRate, 1)
assert.equal(first.preservesPitch, true, 'standard pitch preservation is enabled')
assert.equal(first.webkitPreservesPitch, true, 'WebKit fallback is enabled')
assert.equal(first.mozPreservesPitch, true, 'Firefox fallback is enabled')
assert.equal(updates.at(-1).active, true)
assert.equal(updates.at(-1).playingId, 's0001')
first.currentTime = 1.5
assert.equal(player.position(), 4, 'position follows media time within the clip')
first.currentTime = 2.5
await new Promise(resolve => setTimeout(resolve, 280))
assert.equal(updates.at(-1).playingId, 's0002', 'continuous playback moves the highlight to the next caption')

// Changing speed keeps pitch and needs no position jump.
const beforeRate = player.position()
player.setRate(1.5)
assert.equal(first.playbackRate, 1.5)
assert.equal(first.preservesPitch, true)
assert.equal(player.position(), beforeRate, 'speed change does not move the transcript cursor')
player.cycleRate()
assert.equal(first.playbackRate, 1.75)
player.cycleRate()
assert.equal(first.playbackRate, 2)
player.cycleRate()
assert.equal(first.playbackRate, 1, 'the five rates cycle back to normal')
assert.deepEqual(PLAYBACK_RATES, [1, 1.25, 1.5, 1.75, 2])
player.setRate(3)
assert.equal(first.playbackRate, 1, 'unsupported speeds are ignored')

// At a 30s window boundary the prefetched native clip starts immediately.
first.currentTime = 30
first.finish()
await settle()
assert.equal(audios.length, 3, 'the playing window prefetches the following window too')
const second = audios[1]
assert.equal(second.plays, 1, 'playback continues into the next clip')
assert.ok(requests[1].path.includes('t0=32.5&t1=62.5&exact=1'), 'the next window begins exactly at the previous edge')
assert.equal(
  requests[1].path.includes('source='),
  false,
  'after the mic-to-remote handover the next window still carries both tracks',
)
assert.ok(requests[2].path.includes('t0=62.5&t1=92.5&exact=1'), 'the third window is prefetched')
assert.equal(updates.at(-1).active, true)
assert.equal(player.position(), 32.5)
assert.equal(urls.get(firstUrl).revoked, true, 'finished clip URLs are released')

// Pausing remembers media time; resuming requests from exactly there.
second.currentTime = 4
await player.start(id, null)
assert.equal(updates.at(-1).active, false)
assert.equal(player.position(), 36.5)
assert.equal(second.paused, true)
const beforeResume = audios.length
await player.start(id, null)
await settle()
assert.ok(requests.some(item => item.path.includes('t0=36.5&t1=66.5&exact=1')))
assert.equal(audios[beforeResume].plays, 1, 'resume starts at the remembered media position')
assert.equal(updates.at(-1).active, true)

// Seeking while playing replaces the clip at the target and still continues.
await player.seek(id, 5, captions)
await settle()
assert.ok(requests.at(-2).path.includes('t0=5&t1=35&exact=1') || requests.at(-1).path.includes('t0=5&t1=35&exact=1'))
assert.equal(updates.at(-1).active, true)
assert.equal(updates.at(-1).playingId, 's0002')
player.stop(true)
assert.equal(updates.at(-1).active, false)
assert.equal(player.position(), 0)

// The timestamp-style call without continuing remains bounded to that caption.
requests.length = 0
await player.start(id, captions[0], captions, { restart: true })
await settle()
assert.ok(
  requests[0].path.includes('t0=2.5&t1=4.5&exact=1&source=mic'),
  'timestamp preview still stops after the sentence',
)
const bounded = audios.at(-1)
bounded.currentTime = 2
bounded.finish()
await settle()
assert.equal(updates.at(-1).active, false, 'the bounded preview ends at the recorded caption edge')
assert.equal(failures.length, 0)

URL.createObjectURL = originalCreate
URL.revokeObjectURL = originalRevoke
console.log('media playback: all assertions passed')
