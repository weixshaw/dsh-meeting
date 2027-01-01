/** HTTP boundary tests: origin policy, route matching and JSON body validation. */
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import {
  CORS_ALLOW_METHODS,
  allowedOrigin,
  corsHeadersFor,
  decodeSegment,
  flattenRoutes,
  matchPattern,
  paginationLimit,
  readJsonBody,
} from '../engine/http.js'

const origin = value => ({ headers: { origin: value } })
assert.equal(allowedOrigin(origin('dsh-app://localhost')), 'dsh-app://localhost')
assert.equal(allowedOrigin(origin('http://127.0.0.1:12909')), 'http://127.0.0.1:12909')
assert.equal(allowedOrigin(origin('https://localhost:8443')), 'https://localhost:8443')
assert.equal(allowedOrigin(origin('http://[::1]:3000')), 'http://[::1]:3000')
assert.equal(allowedOrigin(origin('https://evil.example')), '')
assert.equal(allowedOrigin(origin('null')), '')
assert.equal(allowedOrigin({ headers: {} }), '')
assert.deepEqual(corsHeadersFor(origin('https://evil.example')), {})
assert.deepEqual(corsHeadersFor(origin('dsh-app://localhost')), {
  'access-control-allow-origin': 'dsh-app://localhost',
  vary: 'origin',
})
assert.ok(
  CORS_ALLOW_METHODS.split(',').includes('PATCH'),
  'saving the meeting info editor is allowed through a browser preflight',
)
for (const method of ['GET', 'POST', 'PATCH', 'OPTIONS'])
  assert.ok(CORS_ALLOW_METHODS.split(',').includes(method), `preflight allows ${method}`)

assert.equal(decodeSegment('a%20b'), 'a b')
assert.equal(decodeSegment('%E4%BC%9A%E8%AE%AE'), '会议')
assert.equal(decodeSegment('%E0%A4%A'), null)

assert.deepEqual(matchPattern('/meetings/:id', '/meetings/20260101-000000'), { id: '20260101-000000' })
assert.equal(matchPattern('/meetings/:id', '/meetings/20260101-000000/recut'), null)
assert.equal(matchPattern('/meetings/:id', '/other/20260101-000000'), null)
assert.deepEqual(matchPattern('/health', '/health'), {})
assert.equal(matchPattern('/health', '/ready'), null)
assert.deepEqual(matchPattern('/a/:x/:y', '/a/1/2'), { x: '1', y: '2' })

const caps = { defaultQueueLimit: 64, maxQueueLimit: 400 }
assert.equal(paginationLimit(new URL('http://x/state'), caps), 64)
assert.equal(paginationLimit(new URL('http://x/state?limit=10'), caps), 10)
assert.equal(paginationLimit(new URL('http://x/state?limit=9999'), caps), 400)
assert.equal(paginationLimit(new URL('http://x/state?limit=-5'), caps), 1)
assert.equal(paginationLimit(new URL('http://x/state?limit=bad'), caps), 64)

const groups = [[{ method: 'A' }], [{ method: 'B' }, { method: 'C' }]]
assert.deepEqual(
  flattenRoutes(groups).map(route => route.method),
  ['A', 'B', 'C'],
)

/**
 * Drive readJsonBody with a complete request. The handler decides the response
 * just like a real route; transport failures are answered by the helper. `text`
 * is the whole body, or the chunks it arrives in.
 */
const body = (text, handler, maxBytes) =>
  new Promise(resolve => {
    const req = Readable.from(Array.isArray(text) ? text : [Buffer.from(text)])
    req.headers = {}
    const res = {
      statusCode: 0,
      writeHead(code) {
        this.statusCode = code
      },
      end(response) {
        resolve({ status: this.statusCode, body: response ? JSON.parse(response) : null })
      },
    }
    readJsonBody(req, res, payload => handler(payload, res), maxBytes)
  })

const echo = (payload, response) => {
  response.writeHead(200)
  response.end(JSON.stringify(payload))
}

assert.deepEqual(
  await body('{"x":1}', (payload, response) => {
    response.writeHead(200)
    response.end(JSON.stringify(payload))
  }),
  { status: 200, body: { x: 1 } },
)
assert.deepEqual(await body('{bad json', () => {}), { status: 400, body: { error: 'bad-json' } })
assert.deepEqual(await body('[1,2]', () => {}), { status: 400, body: { error: 'bad-json' } })
assert.deepEqual(await body('null', () => {}), { status: 400, body: { error: 'bad-json' } })
assert.deepEqual(
  await body('', (payload, response) => {
    response.writeHead(200)
    response.end(JSON.stringify(payload))
  }),
  { status: 200, body: {} },
  'an empty body is accepted as an empty object, matching the original route contract',
)
assert.deepEqual(await body('{}', () => {}, 0), { status: 413, body: { error: 'body-too-large' } })
// The cap is in bytes, which is what memory holds: é is one character and two.
assert.deepEqual(await body('{"a":"é"}', echo, 9), { status: 413, body: { error: 'body-too-large' } })
assert.deepEqual(await body('{"a":"é"}', echo, 10), { status: 200, body: { a: 'é' } })
// A multi-byte character split across two chunks must survive the decode. Decoding
// each chunk on its own — which is what the body used to do — reads 会 as U+FFFD.
const split = Buffer.from('{"a":"会"}')
const at = split.indexOf(0xe4) + 2
assert.deepEqual(await body([split.subarray(0, at), split.subarray(at)], echo), {
  status: 200,
  body: { a: '会' },
})
assert.deepEqual(
  await body('{"a":1}', () => {
    throw new Error('boom')
  }),
  { status: 500, body: { error: 'internal' } },
)
// A handler that fails after an await used to only log the error, leaving the
// caller waiting for a response that never came.
assert.deepEqual(
  await body('{"a":1}', async () => {
    throw new Error('boom later')
  }),
  { status: 500, body: { error: 'internal' } },
  'an async handler that fails before answering is a 500',
)
assert.deepEqual(
  await body('{"a":1}', async (payload, response) => {
    await new Promise(resolve => setTimeout(resolve, 5))
    response.writeHead(202)
    response.end(JSON.stringify(payload))
  }),
  { status: 202, body: { a: 1 } },
  'an async handler that answers itself is left alone',
)

console.log('http contract: origin, routing, paging and body limits passed')
