/**
 * The caption queue of the capture service: order, the bound on the audio
 * waiting for the recogniser, and what becomes of segments still queued when
 * their meeting is sealed.
 *
 *   node tools/test-caption-queue.mjs
 *
 * No model is loaded. The recogniser is a test double whose answers are held
 * back until the test releases them, which is what a slow server looks like
 * from the engine; the HTTP engine is selected only because its start gate
 * asks for nothing but the VAD file. The double takes three requests at once,
 * as the HTTP recogniser does, so the import sections see the parallel path.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCapture, DRAIN_TIMEOUT_MS, MAX_PENDING_SECONDS } from '../engine/capture.js'

const RATE = 16000
const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-queue-'))
const models = mkdtempSync(join(tmpdir(), 'dsh-meeting-queue-models-'))
mkdirSync(join(models, 'vad'))
writeFileSync(join(models, 'vad', 'silero_vad.onnx'), '')

/** A segment of `seconds` of audio; its first sample carries its start time. */
const segment = (seconds, t0 = 0) => {
  const samples = new Float32Array(Math.round(seconds * RATE))
  samples[0] = t0
  return { samples, t0, t1: t0 + seconds }
}

/** Let the queue take its next turn. */
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

/**
 * One engine-less runtime whose recogniser answers on the test's schedule:
 * every call waits until the test answers it — `answer(t0)` for one segment,
 * `release()` for every one from then on — then answers with the segment's
 * start time, or rejects while `control.fail` is set, which is what a dead
 * server is.
 */
function makeCapture({ drainTimeoutMs = DRAIN_TIMEOUT_MS } = {}) {
  const calls = []
  const control = { fail: false }
  const answers = new Map()
  let open = false
  const settle = (samples, resolve, reject) => {
    if (control.fail) reject(new Error('server down'))
    else resolve({ text: `t0=${samples[0]}`, lang: 'en' })
  }
  const answer = t0 => {
    const pending = answers.get(t0)
    if (!pending) return
    answers.delete(t0)
    pending()
  }
  const release = () => {
    open = true
    for (const t0 of [...answers.keys()]) answer(t0)
  }
  const state = { status: 'idle', dir: null, startedAt: 0, captions: [], seq: 0 }
  const runtime = {
    root,
    models,
    language: 'auto',
    settings: {
      asrEngine: 'openai-http',
      asrBaseUrl: 'http://127.0.0.1:9',
      minRms: 0,
      refine: false,
      autoDiarize: false,
    },
    state,
    caps: { maxCaptions: 100, drainTimeoutMs },
    recognizer: {
      concurrency: 3,
      transcribe: samples =>
        new Promise((resolve, reject) => {
          calls.push(samples[0])
          if (open) return settle(samples, resolve, reject)
          answers.set(samples[0], () => settle(samples, resolve, reject))
        }),
    },
    webSocket: { OPEN: 1 },
    broadcast: () => {},
    diarization: { resetJob() {}, isActive: () => false },
    refinement: {
      resetForNewMeeting() {},
      reserve() {},
      release() {},
      skip() {},
      clearSkipped() {},
      view: () => ({ skipped: null }),
      isActive: () => false,
    },
    translate: { resetForNewMeeting() {}, markStopped() {} },
    recut: { isActive: () => false },
    sidecars: { remoteAudioStatus: () => 'off', ensureSystemAudio() {}, ensureOverlay() {} },
  }
  return { capture: createCapture(runtime), state, calls, control, answer, release }
}

// The service narrates every caption, skip and failure; that is its log, not
// this test's output.
const quiet = { log: console.log, warn: console.warn, error: console.error }
console.log = () => {}
console.warn = () => {}
console.error = () => {}

try {
  assert.equal(MAX_PENDING_SECONDS, 60)

  // ── a live recording gives up its oldest waiting audio at the bound ──
  {
    const { capture, state, calls, release } = makeCapture()
    capture.start()
    assert.equal(state.status, 'recording')
    capture.submit(segment(30, 0))
    await tick() // in flight, held by the server
    capture.submit(segment(30, 30))
    capture.submit(segment(30, 60))
    assert.equal(state.droppedCaptions, 0, 'the bound itself is allowed')
    capture.submit(segment(30, 90))
    assert.equal(state.droppedCaptions, 1, 'beyond it the oldest waiting segment goes')
    release()
    await capture.stop()
    assert.deepEqual(
      state.captions.map(caption => caption.text),
      ['t0=0', 't0=60', 't0=90'],
      'the rest land in order, and the dropped one is never sent',
    )
    assert.equal(calls.length, 3)
  }

  // ── an import is asked to wait instead, and never loses a segment ──
  // The recogniser takes three requests at once, and the bound counts what is
  // in flight as well as what waits, so the sender is still stopped at sixty
  // seconds of audio and no more than that is held for the recogniser.
  {
    const { capture, state, calls, release } = makeCapture()
    capture.start()
    const sent = []
    capture.noteImport('weekly.mp3', { readyState: 1, send: data => sent.push(JSON.parse(data)) })
    for (let index = 0; index < 6; index++) capture.submit(segment(10, index * 10))
    assert.equal(calls.length, 3, "three segments are in flight at once: the recogniser's concurrency")
    assert.deepEqual(sent, [], 'the sender is not stopped at the bound: three in flight and three waiting')
    capture.submit(segment(10, 60))
    assert.deepEqual(
      sent.map(message => message.running),
      [false],
      'past it, the sender waits',
    )
    assert.equal(state.droppedCaptions, 0)
    release()
    await capture.stop()
    assert.deepEqual(
      sent.map(message => message.running),
      [false, true],
      'and continues once the recogniser is half caught up',
    )
    assert.deepEqual(
      state.captions.map(caption => caption.text),
      ['t0=0', 't0=10', 't0=20', 't0=30', 't0=40', 't0=50', 't0=60'],
      'every segment lands, in the order the VAD produced them',
    )
  }

  // ── an import commits in VAD order however the server answers ──
  {
    const { capture, state, calls, answer } = makeCapture()
    capture.start()
    capture.noteImport('weekly.mp3', { readyState: 1, send: () => {} })
    capture.submit(segment(5, 0))
    capture.submit(segment(5, 5))
    capture.submit(segment(5, 10))
    assert.equal(calls.length, 3)
    answer(10)
    answer(5) // the later segments answer first
    await tick()
    await tick()
    assert.equal(state.captions.length, 0, 'an answer waits its turn: nothing lands before the first segment')
    assert.equal(state.seq, 0)
    answer(0)
    await capture.stop()
    assert.deepEqual(
      state.captions.map(caption => caption.text),
      ['t0=0', 't0=5', 't0=10'],
      'and then all three land in VAD order, numbered as they land',
    )
    assert.deepEqual(
      state.captions.map(caption => caption.seq),
      [1, 2, 3],
    )
  }

  // ── a dead server ends an import's queue the same way ──
  {
    const { capture, state, calls, control, release } = makeCapture()
    control.fail = true
    release()
    capture.start()
    capture.noteImport('weekly.mp3', { readyState: 1, send: () => {} })
    for (let index = 0; index < 6; index++) capture.submit(segment(5, index * 5))
    await capture.stop()
    assert.equal(calls.length, 3, 'three failures in a row are tried, no more')
    assert.equal(state.droppedCaptions, 3, 'the rest are given up on rather than failed one by one')
    assert.equal(state.captions.length, 0)
  }

  // ── a sealed meeting takes no late captions, and the next one inherits none ──
  {
    const { capture, state, calls, release } = makeCapture({ drainTimeoutMs: 20 })
    capture.start()
    capture.submit(segment(10, 0))
    await tick() // in flight, held by the server
    capture.submit(segment(10, 10))
    await capture.stop()
    assert.equal(state.status, 'idle')
    assert.equal(state.droppedCaptions, 2, 'the waiting segment and the request in flight are both given up on')
    // Audio that still arrives is not transcribed either.
    capture.submit(segment(10, 20))
    release() // the server answers, after the seal
    await tick()
    await tick()
    assert.equal(state.captions.length, 0, 'a late answer is not committed into a finalized meeting')
    assert.equal(calls.length, 1, 'and nothing queued behind it is sent')
    assert.equal(state.droppedCaptions, 3)

    capture.start()
    assert.equal(state.droppedCaptions, 0, 'the counter is per session')
    capture.submit(segment(10, 0))
    await capture.stop()
    assert.deepEqual(
      state.captions.map(caption => caption.text),
      ['t0=0'],
    )
  }

  // ── repeated failures end the queue, but not the meeting ──
  {
    const { capture, state, calls, control, release } = makeCapture()
    control.fail = true
    release()
    capture.start()
    for (let index = 0; index < 6; index++) capture.submit(segment(5, index * 5))
    await capture.stop()
    assert.equal(calls.length, 3, 'three failures in a row are tried, no more')
    assert.equal(state.droppedCaptions, 3, 'the rest are given up on rather than failed one by one')
    assert.equal(state.captions.length, 0)

    capture.start()
    control.fail = false
    capture.submit(segment(5, 0))
    await capture.stop()
    assert.deepEqual(
      state.captions.map(caption => caption.text),
      ['t0=0'],
      'a later meeting is not affected',
    )
  }

  // The finalize pass runs 50 ms after a stop; let it finish before the cleanup.
  await new Promise(resolve => setTimeout(resolve, 100))
} finally {
  Object.assign(console, quiet)
  rmSync(root, { recursive: true, force: true })
  rmSync(models, { recursive: true, force: true })
}

console.log('caption queue: bound, import flow control, parallel import and seal passed')
