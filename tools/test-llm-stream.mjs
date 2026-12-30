/** One streaming model call can be aborted without waiting for its deadline. */
import assert from 'node:assert/strict'
import { createLlm } from '../host/llm.js'

const ctx = {
  llm: {
    listProviders: () => [{ id: 'p' }],
    listModels: async () => [{ id: 'm', name: 'M' }],
    resolveModelInfo: async () => ({ reasoning: { efforts: [] } }),
    stream: () => ({
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise(() => {}),
          return: async () => ({ done: true }),
        }
      },
    }),
  },
}
const client = { request: async () => ({ ok: true, json: async () => ({}) }) }
const llm = createLlm({
  ctx,
  client,
  lifecycle: { disposed: false },
  log: () => {},
  logThrottled: () => {},
})

const controller = new AbortController()
const started = Date.now()
const pending = llm.askJson('hello', 'p|m', { signal: controller.signal, timeoutMs: 60000 })
setTimeout(() => controller.abort(), 20)
await assert.rejects(pending, error => error.code === 'cancelled')
assert.ok(Date.now() - started < 5000, 'cancelling does not wait out the model deadline')

await assert.rejects(
  llm.askJson('hello', 'p|m', { timeoutMs: 30 }),
  error => error.code === 'timeout' && /timeout after 30ms/.test(error.message),
  'a timed-out stream is marked so the caller knows not to queue another one',
)

console.log('llm stream cancellation: all checks passed')
