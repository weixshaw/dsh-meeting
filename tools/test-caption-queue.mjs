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
 * asks for nothing but the VAD file.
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
 * every call waits for `release()`, then answers with the segment's start time
 * — or rejects while `control.fail` is set, which is what a dead server is.
 */
function makeCapture({ drainTimeoutMs = DRAIN_TIMEOUT_MS } = {}) {
  const calls = []
  const control = { fail: false }
  let release = () => {}
  const gate = new Promise(resolve => {
    release = resolve
  })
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
      transcribe: async samples => {
        calls.push(samples[0])
        await gate
        if (control.fail) throw new Error('server down')
        return { text: `t0=${samples[0]}`, lang: 'en' }
      },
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
  return { capture: createCapture(runtime), state, calls, control, release }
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
  {
    const { capture, state, release } = makeCapture()
    capture.start()
    const sent = []
    capture.noteImport('weekly.mp3', { readyState: 1, send: data => sent.push(JSON.parse(data)) })
    capture.submit(segment(30, 0))
    await tick()
    capture.submit(segment(30, 30))
    capture.submit(segment(30, 60))
    assert.deepEqual(sent, [], 'the sender is not stopped at the bound')
    capture.submit(segment(30, 90))
    capture.submit(segment(30, 120))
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
    assert.equal(state.captions.length, 5)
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

console.log('caption queue: bound, import flow control and seal passed')
