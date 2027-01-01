/**
 * The HTTP recogniser against a real loopback server with the OpenAI
 * transcription shape: what goes on the wire, what comes back, and how a
 * failing or silent server is reported.
 *
 *   node tools/test-http-recognizer.mjs
 *
 * The server is a plain node:http stub; no model is loaded anywhere.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { createHttpRecognizer, discoverTranscriptionModel } from '../engine/lib/asr.js'

/**
 * `mode` shapes the transcription answer: `ok` returns fixed text, `error`
 * answers 500, `html` answers 200 with a page instead of JSON, `hang` never
 * answers. Every upload is kept for inspection. `modelFailures` is how many
 * further `/v1/models` requests answer 500 before the list is served, and
 * `busyAnswers` how many further uploads answer 503 before they are served.
 */
let mode = 'ok'
let modelFailures = 0
let modelRequests = 0
let busyAnswers = 0
/** @type {{contentType: string, body: Buffer}[]} */
const uploads = []
const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    if (req.method === 'GET' && req.url === '/v1/models') {
      modelRequests++
      if (modelFailures > 0) {
        modelFailures--
        res.statusCode = 500
        return res.end('model still loading')
      }
      res.setHeader('content-type', 'application/json')
      return res.end(
        JSON.stringify({
          data: [
            { id: 'Qwen4-35B-A3B', model_type: 'llm' },
            { id: 'Qwen3-ASR-1.7B-8bit', model_type: 'audio_stt' },
          ],
        }),
      )
    }
    if (req.method === 'POST' && req.url === '/v1/audio/transcriptions') {
      uploads.push({ contentType: String(req.headers['content-type'] ?? ''), body })
      if (mode === 'hang') return
      if (mode === 'error') {
        res.statusCode = 500
        return res.end('model not loaded')
      }
      if (busyAnswers > 0) {
        busyAnswers--
        res.statusCode = 503
        return res.end('model loading')
      }
      if (mode === 'html') {
        res.setHeader('content-type', 'text/html')
        return res.end('<html><body>Service is starting…</body></html>')
      }
      res.setHeader('content-type', 'application/json')
      return res.end(
        JSON.stringify({ text: '  大家好，今天开会。 ', language: 'Chinese', duration: 0.1, segments: [] }),
      )
    }
    res.statusCode = 404
    res.end()
  })
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}`

/** The text of one multipart field, read straight out of the body. */
function field(body, name) {
  const text = body.toString('latin1')
  const at = text.indexOf(`name="${name}"`)
  if (at < 0) return null
  // The part's headers end at the first empty line; the value ends at the boundary.
  const start = text.indexOf('\r\n\r\n', at) + 4
  const end = text.indexOf('\r\n--', start)
  return text.slice(start, end)
}

/** The uploaded file's bytes: everything after the part header up to the boundary. */
function fileBytes(body) {
  const at = body.indexOf('filename="segment.wav"')
  assert.ok(at >= 0, 'the upload names the file')
  const start = body.indexOf('\r\n\r\n', at) + 4
  const end = body.lastIndexOf('\r\n--')
  return body.subarray(start, end)
}

try {
  const samples = new Float32Array(1600)
  samples[0] = 0.5

  // ── one segment: a WAV and the model on the wire, text and language back ──
  const recognizer = createHttpRecognizer({ baseUrl, model: 'Qwen3-ASR-1.7B-8bit', timeoutMs: 5000 })
  const result = await recognizer.transcribe(samples, 'zh')
  assert.deepEqual({ text: result.text, lang: result.lang }, { text: '大家好，今天开会。', lang: 'zh' })
  assert.equal(result.raw.language, 'Chinese', 'the raw answer is kept for callers that want it')

  const upload = uploads.at(-1)
  assert.match(upload.contentType, /^multipart\/form-data; boundary=/)
  assert.equal(field(upload.body, 'model'), 'Qwen3-ASR-1.7B-8bit')
  assert.equal(field(upload.body, 'language'), 'zh', 'a locked language is sent as a hint')
  assert.equal(field(upload.body, 'response_format'), 'json')
  const wav = fileBytes(upload.body)
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt32LE(4), 36 + 3200, 'the WAV holds exactly the segment')
  assert.equal(wav.readUInt32LE(24), 16000)
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readInt16LE(44), 16384, 'the first sample survived the encoding')

  // `auto` sends no hint, so the server detects the language itself.
  await recognizer.transcribe(samples, 'auto')
  assert.equal(field(uploads.at(-1).body, 'language'), null)

  // ── an empty model is discovered once from /v1/models ──
  assert.equal(await discoverTranscriptionModel(baseUrl), 'Qwen3-ASR-1.7B-8bit', 'the audio_stt entry is preferred')
  const automatic = createHttpRecognizer({ baseUrl, timeoutMs: 5000 })
  await automatic.transcribe(samples)
  assert.equal(field(uploads.at(-1).body, 'model'), 'Qwen3-ASR-1.7B-8bit')
  await automatic.transcribe(samples)
  assert.equal(field(uploads.at(-1).body, 'model'), 'Qwen3-ASR-1.7B-8bit')

  // A server that lists no speech model is told apart from one that cannot be asked.
  const noSpeech = await discoverTranscriptionModel(baseUrl, {
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: [{ id: 'x', model_type: 'llm' }] }) }),
  })
  assert.equal(noSpeech, null)
  const unreachable = await discoverTranscriptionModel(baseUrl, {
    fetchImpl: async () => {
      throw new Error('down')
    },
  })
  assert.equal(unreachable, null)
  const listing = await discoverTranscriptionModel(baseUrl, {
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: [{ id: 'some-whisper-large' }] }) }),
  })
  assert.equal(listing, 'some-whisper-large', 'an id that names ASR counts when no type is given')

  // ── failures are errors with the server's words in them ──
  mode = 'error'
  const uploadsBefore = uploads.length
  await assert.rejects(recognizer.transcribe(samples), /answered 500: model not loaded/)
  assert.equal(uploads.length, uploadsBefore + 1, 'a 500 is a verdict on the request and is not retried')
  mode = 'hang'
  await assert.rejects(
    createHttpRecognizer({ baseUrl, model: 'm', timeoutMs: 300 }).transcribe(samples),
    /unreachable at .*\/v1\/audio\/transcriptions: no answer within 0s/,
  )
  mode = 'html'
  await assert.rejects(
    recognizer.transcribe(samples),
    /answered 200 with non-JSON: <html><body>Service is starting/,
    'a page served with a 200 is reported as what it is, not as a JSON parse error',
  )
  mode = 'ok'
  const after = await recognizer.transcribe(samples)
  assert.equal(after.text, '大家好，今天开会。', 'a failed request does not poison the recogniser')

  // ── "not now" is asked again once; a verdict is not ──
  const settled = uploads.length
  busyAnswers = 1
  const recovered503 = await recognizer.transcribe(samples)
  assert.equal(recovered503.text, '大家好，今天开会。', 'a 503 while the model loads is retried once and recovers')
  assert.equal(uploads.length, settled + 2, 'the repeat is exactly one more request')
  busyAnswers = 2
  await assert.rejects(recognizer.transcribe(samples), /answered 503: model loading/, 'a second "not now" is final')
  assert.equal(uploads.length, settled + 4)

  // ── a failed lookup is tried again, not remembered ──
  // The server that was not ready for the first caption is asked again on a
  // later one; it used to be asked once, so every caption after a slow start
  // failed with "set asrModel" until the engine restarted.
  modelFailures = 1
  const before = modelRequests
  const recovering = createHttpRecognizer({ baseUrl, timeoutMs: 5000, discoveryRetryMs: 200 })
  const first = await recovering.transcribe(samples).catch(error => error)
  assert.match(first.message, /cannot read the model list at .*\/v1\/models: HTTP 500/)
  const second = await recovering.transcribe(samples).catch(error => error)
  assert.equal(second, first, 'inside the retry window the last failure is repeated without a request')
  assert.equal(modelRequests, before + 1)
  await new Promise(resolve => setTimeout(resolve, 250))
  const recovered = await recovering.transcribe(samples)
  assert.equal(recovered.text, '大家好，今天开会。', 'the next lookup finds the model')
  assert.equal(field(uploads.at(-1).body, 'model'), 'Qwen3-ASR-1.7B-8bit')
  await recovering.transcribe(samples)
  assert.equal(modelRequests, before + 2, 'a successful lookup is remembered for the recogniser’s life')

  // A server that lists no speech model is a configuration problem, and says so.
  const none = createHttpRecognizer({
    baseUrl,
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: [{ id: 'x', model_type: 'llm' }] }) }),
  })
  await assert.rejects(none.transcribe(samples), /no speech model listed by .*\/v1\/models; set asrModel/)

  // A trailing slash on the address joins into one path.
  assert.equal(
    createHttpRecognizer({ baseUrl: `${baseUrl}/`, model: 'm' }).endpoint,
    `${baseUrl}/v1/audio/transcriptions`,
  )
} finally {
  server.close()
}

console.log('http recogniser: all checks passed')
