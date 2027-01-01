/** Giving up on AI correction must not keep retrying already-translated captions. */
import assert from 'node:assert/strict'
import { createTranslateLoop } from '../host/translate-loop.js'

// The host's retry backoff runs twenty times faster (see host/clock.js), so
// the three attempts and the silence after them fit in a second.
process.env.DSH_MEETING_TIME_SCALE = '0.05'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const OriginalWebSocket = globalThis.WebSocket
globalThis.WebSocket = class {
  addEventListener() {}
  close() {}
}
const world = {
  prompts: 0,
  translations: 0,
  async fetchQueue() {
    return {
      dir: 'fake-meeting',
      status: 'recording',
      mode: 'live',
      maxSeq: 1,
      targets: ['en'],
      translateModel: 'translate-model',
      translateEffort: 'off',
      aiCorrect: true,
      aiCorrectModel: 'broken-correction-model',
      aiCorrectEffort: 'off',
      aiCorrectPrompt: '',
      aiSignature: 'signature',
      overlayLines: 3,
      captions: [
        {
          id: 's0001',
          seq: 1,
          lang: 'zh',
          text: 'already translated',
          rawText: 'already translated',
          missing: [],
          refresh: ['en'],
          correct: true,
          aiRev: 0,
          context: [],
        },
      ],
    }
  },
  async request(url) {
    if (url === '/translations') this.translations += 1
    return { ok: true, status: 200, json: async () => ({ applied: 0, stale: true }) }
  },
  async api() {},
}
const client = {
  fetchQueue: (...args) => world.fetchQueue(...args),
  request: (...args) => world.request(...args),
  api: (...args) => world.api(...args),
}
const llm = {
  async askJson() {
    world.prompts += 1
    return null
  },
}
const lifecycle = { disposed: false }
const loop = createTranslateLoop({
  port: 1,
  client,
  llm,
  lifecycle,
  log() {},
  logThrottled() {},
})
loop.start()
try {
  for (let i = 0; i < 250 && world.prompts < 3; i++) await sleep(100)
  assert.equal(world.prompts, 3, 'the correction budget is three attempts')
  // A retry would be scheduled within the scaled backoff; none may arrive.
  await sleep(300)
  assert.equal(world.prompts, 3, 'after giving up, a fully translated caption gets no more model calls')
  assert.equal(world.translations, 0, 'refresh targets are not treated as missing translations')
  console.log('AI correction give-up: refresh work stops with the failed correction')
} finally {
  lifecycle.disposed = true
  loop.stop()
  loop.stopEvents()
  globalThis.WebSocket = OriginalWebSocket
}
