/**
 * The recognition-engine settings and the pieces the HTTP recogniser rests on:
 * defaults, normalisation, engine-aware readiness, WAV encoding, language tags.
 *
 * No model and no server: theSenseVoice recogniser is never loaded here, and
 * the one HTTP call goes to a closed port so the failure shape is what is
 * under test, not a server.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createHttpRecognizer,
  createRecognizerFor,
  listTranscriptionModels,
  mapLanguageTag,
  recognitionApiBase,
  recognitionEndpoints,
} from '../engine/lib/asr.js'
import { missingRecognitionMessage, recognitionStatus, recognizerConfig } from '../engine/lib/recognition.js'
import { DEFAULT_SETTINGS, applySettingsPatch, loadSettings, normalizeBaseUrl } from '../engine/settings-store.js'
import { pcm16Wav, readWav } from '../engine/lib/wav.js'

// ── defaults: the local model stays the default, the server has a sane address ──
assert.equal(DEFAULT_SETTINGS.asrEngine, 'sensevoice', 'a fresh install keeps the local model')
assert.equal(DEFAULT_SETTINGS.asrBaseUrl, 'http://127.0.0.1:8000', 'the server address defaults to loopback')
assert.equal(DEFAULT_SETTINGS.asrModel, '', 'the model is discovered from /v1/models unless set')
assert.equal(DEFAULT_SETTINGS.asrTimeoutSeconds, 60, 'a segment gets a minute before the request is abandoned')

// ── the address: http(s) only, no trailing slash, bounded ──
assert.equal(normalizeBaseUrl('http://127.0.0.1:8000/', 'fallback'), 'http://127.0.0.1:8000')
assert.equal(normalizeBaseUrl('  https://host:443/v1///  ', 'fallback'), 'https://host:443/v1')
assert.equal(normalizeBaseUrl('ftp://host', 'fallback'), 'fallback', 'only http and https can be fetched')
assert.equal(normalizeBaseUrl('javascript:alert(1)', 'fallback'), 'fallback')
assert.equal(normalizeBaseUrl('not a url', 'fallback'), 'fallback')
assert.equal(normalizeBaseUrl('', 'fallback'), 'fallback')
assert.equal(normalizeBaseUrl(42, 'fallback'), 'fallback')
assert.equal(normalizeBaseUrl(`http://${'a'.repeat(600)}.com`, 'fallback').length, 512, 'a huge address is bounded')

// ── PATCH: every field goes through the same normaliser as load ──
const settings = { ...DEFAULT_SETTINGS }
applySettingsPatch(settings, {
  asrEngine: 'openai-http',
  asrBaseUrl: 'http://localhost:1234/',
  asrModel: 'Qwen3-ASR-1.7B-8bit',
  asrTimeoutSeconds: 120,
})
assert.equal(settings.asrEngine, 'openai-http')
assert.equal(settings.asrBaseUrl, 'http://localhost:1234')
assert.equal(settings.asrModel, 'Qwen3-ASR-1.7B-8bit')
assert.equal(settings.asrTimeoutSeconds, 120)

applySettingsPatch(settings, { asrEngine: 'bogus', asrBaseUrl: 'javascript:alert(1)', asrTimeoutSeconds: 1 })
assert.equal(settings.asrEngine, 'sensevoice', 'an unknown engine falls back to the default')
assert.equal(settings.asrBaseUrl, DEFAULT_SETTINGS.asrBaseUrl, 'an unusable address falls back to the default')
assert.equal(settings.asrTimeoutSeconds, 5, 'the timeout is bounded below')

applySettingsPatch(settings, { asrModel: '   ' })
assert.equal(settings.asrModel, '', 'a blank model means "discover it"')

// ── settings.json: junk falls back, numeric strings are accepted ──
const file = join(mkdtempSync(join(tmpdir(), 'dsh-meeting-asr-')), 'settings.json')
writeFileSync(file, JSON.stringify({ asrEngine: 7, asrBaseUrl: 'gopher://x', asrTimeoutSeconds: '30', asrModel: 'm' }))
const loaded = loadSettings(file)
assert.equal(loaded.asrEngine, 'sensevoice')
assert.equal(loaded.asrBaseUrl, DEFAULT_SETTINGS.asrBaseUrl)
assert.equal(loaded.asrTimeoutSeconds, 30)
assert.equal(loaded.asrModel, 'm')

// ── readiness follows the engine, not the SenseVoice files alone ──
const models = mkdtempSync(join(tmpdir(), 'dsh-meeting-asr-models-'))
try {
  const http = { asrEngine: 'openai-http', asrBaseUrl: 'http://127.0.0.1:8000', asrModel: 'm' }
  assert.deepEqual(recognitionStatus({ models, settings: {} }), {
    engine: 'sensevoice',
    ready: false,
    reason: 'no-model',
    baseUrl: '',
    model: '',
  })
  assert.deepEqual(recognitionStatus({ models, settings: { ...http, asrBaseUrl: 'nope' } }).reason, 'no-url')
  assert.equal(recognitionStatus({ models, settings: http }).reason, 'no-vad', 'the VAD file is still required')

  mkdirSync(join(models, 'vad'))
  writeFileSync(join(models, 'vad', 'silero_vad.onnx'), 'x')
  const ready = recognitionStatus({ models, settings: http })
  assert.deepEqual(ready, {
    engine: 'openai-http',
    ready: true,
    reason: null,
    baseUrl: 'http://127.0.0.1:8000',
    model: 'm',
  })
  assert.equal(recognitionStatus({ models, settings: {} }).reason, 'no-model', 'SenseVoice still needs its own files')

  mkdirSync(join(models, 'sensevoice'))
  writeFileSync(join(models, 'sensevoice', 'model.int8.onnx'), 'x')
  writeFileSync(join(models, 'sensevoice', 'tokens.txt'), 'x')
  assert.equal(recognitionStatus({ models, settings: {} }).ready, true)

  assert.equal(missingRecognitionMessage({ reason: 'no-url' }), '语音识别服务地址为空')
  assert.equal(missingRecognitionMessage({ reason: 'no-vad' }), '缺少语音分段模型')
  assert.equal(missingRecognitionMessage({ reason: 'no-model' }), '缺少语音识别模型')

  // The snapshot a recogniser is built from.
  assert.deepEqual(recognizerConfig(http), {
    engine: 'openai-http',
    baseUrl: 'http://127.0.0.1:8000',
    model: 'm',
    timeoutMs: 60_000,
    threads: 14,
  })
  assert.deepEqual(recognizerConfig({ asrTimeoutSeconds: 0 }), {
    engine: 'sensevoice',
    baseUrl: '',
    model: '',
    timeoutMs: 60_000,
    threads: 14,
  })
  assert.equal(recognizerConfig({ asrTimeoutSeconds: '120' }).timeoutMs, 120_000)
  assert.equal(recognizerConfig({ threads: 99 }).threads, 32, 'threads are bounded like the setting')

  // The factory hands back an HTTP recogniser with the endpoint joined once.
  const recognizer = createRecognizerFor('openai-http', { models, ...recognizerConfig(http) })
  assert.equal(recognizer.endpoint, 'http://127.0.0.1:8000/v1/audio/transcriptions')
  assert.deepEqual(
    recognitionEndpoints('https://api.example.com/V1/AUDIO/TRANSCRIPTIONS?api-version=2026-01-01'),
    {
      base: 'https://api.example.com/v1',
      models: 'https://api.example.com/v1/models?api-version=2026-01-01',
      transcriptions: 'https://api.example.com/v1/audio/transcriptions?api-version=2026-01-01',
    },
    'query strings survive and /v1 casing is canonical',
  )
  assert.deepEqual(
    recognitionEndpoints('https://gateway.example/api/audio/transcriptions'),
    {
      base: 'https://gateway.example/api',
      models: 'https://gateway.example/api/models',
      transcriptions: 'https://gateway.example/api/audio/transcriptions',
    },
    'a complete non-v1 transcription endpoint is not given an extra /v1',
  )
  assert.equal(
    createHttpRecognizer({ baseUrl: 'https://api.example.com/v1?api-version=7' }).endpoint,
    'https://api.example.com/v1/audio/transcriptions?api-version=7',
  )
  assert.equal(recognizer.model, 'm')
  for (const entered of [
    'http://127.0.0.1:8000',
    'http://127.0.0.1:8000/',
    'http://127.0.0.1:8000/v1',
    'http://127.0.0.1:8000/api/v1',
    'http://127.0.0.1:8000/v1/audio/transcriptions',
  ]) {
    const expected = /api\/v1$/.test(entered)
      ? 'http://127.0.0.1:8000/api/v1/audio/transcriptions'
      : 'http://127.0.0.1:8000/v1/audio/transcriptions'
    assert.equal(recognitionApiBase(entered) + '/audio/transcriptions', expected, `remote API form ${entered}`)
  }
  assert.throws(
    () => createRecognizerFor('openai-http', { models, baseUrl: 'nope' }),
    /invalid transcription server address/,
  )
  assert.throws(() => createHttpRecognizer({ baseUrl: '' }), /invalid transcription server address/)
  for (const base of [
    'https://api.example.com',
    'https://api.example.com/v1',
    'https://api.example.com/v1/audio/transcriptions',
  ]) {
    const requested = []
    const listed = await listTranscriptionModels(base, {
      fetchImpl: async url => {
        requested.push(url)
        return { ok: true, json: async () => ({ data: [{ id: 'Qwen3-ASR', model_type: 'audio_stt' }] }) }
      },
    })
    assert.deepEqual(requested, ['https://api.example.com/v1/models'])
    assert.equal(listed.picked, 'Qwen3-ASR')
  }
} finally {
  rmSync(models, { recursive: true, force: true })
}

// ── language tags: names, regional tags and SenseVoice's wrapper all resolve ──
assert.equal(mapLanguageTag('Chinese'), 'zh')
assert.equal(mapLanguageTag('zh-CN'), 'zh')
assert.equal(mapLanguageTag('zh_TW'), 'zh')
assert.equal(mapLanguageTag('<|ja|>'), 'ja')
assert.equal(mapLanguageTag('Japanese'), 'ja')
assert.equal(mapLanguageTag('English'), 'en')
assert.equal(mapLanguageTag('fr'), 'fr')
assert.equal(mapLanguageTag('French'), 'fr')
assert.equal(mapLanguageTag('Klingon'), null, 'an unknown name is not a code')
assert.equal(mapLanguageTag(''), null)
assert.equal(mapLanguageTag(null), null)
assert.equal(mapLanguageTag(undefined), null)

// ── the WAV a segment travels as: a canonical 16 kHz mono PCM16 file ──
const wav = pcm16Wav(Float32Array.from([0, 0.5, -0.5, 1]), 16000)
assert.equal(wav.length, 44 + 8)
assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
assert.equal(wav.readUInt32LE(4), 36 + 8)
assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
assert.equal(wav.toString('ascii', 12, 16), 'fmt ')
assert.equal(wav.readUInt32LE(16), 16)
assert.equal(wav.readUInt16LE(20), 1, 'PCM')
assert.equal(wav.readUInt16LE(22), 1, 'mono')
assert.equal(wav.readUInt32LE(24), 16000)
assert.equal(wav.readUInt32LE(28), 32000)
assert.equal(wav.readUInt16LE(32), 2)
assert.equal(wav.readUInt16LE(34), 16)
assert.equal(wav.toString('ascii', 36, 40), 'data')
assert.equal(wav.readUInt32LE(40), 8)
assert.equal(wav.readInt16LE(44), 0)
assert.equal(wav.readInt16LE(46), 16384)
assert.equal(wav.readInt16LE(48), -16383, 'half rounds toward +∞: round(-16383.5) is -16383')
assert.equal(wav.readInt16LE(50), 32767)
// And it reads back as the same samples through the engine's own reader.
const wavPath = join(mkdtempSync(join(tmpdir(), 'dsh-meeting-asr-wav-')), 'segment.wav')
writeFileSync(wavPath, wav)
const back = readWav(wavPath)
assert.equal(back.sampleRate, 16000)
assert.deepEqual(
  [...back.samples].map(v => Math.round(v * 32768)),
  [0, 16384, -16383, 32767],
)

// ── a server that is not there is reported, not crashed on ──
const dead = createHttpRecognizer({ baseUrl: 'http://127.0.0.1:1', model: 'm', timeoutMs: 2000 })
await assert.rejects(
  dead.transcribe(new Float32Array(1600)),
  /transcription server unreachable at http:\/\/127\.0\.0\.1:1\/v1\/audio\/transcriptions/,
)
// Nothing is sent for an empty segment, so a server that is down cannot fail it.
const before = await dead.transcribe(new Float32Array(0))
assert.deepEqual(before, { text: '', lang: null, raw: null })

console.log('asr settings and recogniser pieces: all checks passed')
