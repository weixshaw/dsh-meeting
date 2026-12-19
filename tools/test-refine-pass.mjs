/**
 * The refinement pass against a fake recogniser: what goes out per caption,
 * what the previous line contributes, and what `assignRefined` keeps.
 *
 *   node tools/test-refine-pass.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isHallucination, refineAvailable, refineCaptions, assignRefined } from '../engine/lib/refine.js'

// ── availability follows the engine, not a Windows-only binary ──
const models = mkdtempSync(join(tmpdir(), 'dsh-meeting-refine-'))
try {
  mkdirSync(join(models, 'vad'))
  writeFileSync(join(models, 'vad', 'silero_vad.onnx'), 'x')
  const http = { asrEngine: 'openai-http', asrBaseUrl: 'http://127.0.0.1:8000', asrModel: 'm' }
  assert.equal(refineAvailable({ models, settings: http }), true)
  assert.equal(refineAvailable({ models, settings: {} }), false, 'SenseVoice has no second pass')
  assert.equal(
    refineAvailable({ models, settings: { ...http, asrBaseUrl: '' } }),
    false,
    'an unconfigured server cannot refine',
  )

  // ── one request per caption, in order, with the previous line as context ──
  const calls = []
  const recognizer = {
    async transcribe(samples, lang, context) {
      calls.push({ samples: samples.length, lang, context })
      return { text: `修正${calls.length}`, lang: 'zh' }
    },
  }
  const captions = [
    { id: 's0001', t0: 0, t1: 2, text: '原文一', lang: 'zh' },
    { id: 's0002', t0: 3, t1: 5, text: '原文二', lang: 'zh' },
    { id: 's0003', t0: 7, t1: 9, text: '原文三', lang: 'auto' },
  ]
  const progress = []
  const segments = await refineCaptions({
    recognizer,
    samples: new Float32Array(16000 * 10),
    captions,
    source: 'mic',
    onProgress: f => progress.push(f),
  })
  assert.equal(calls.length, 3)
  assert.equal(calls[0].lang, 'zh')
  assert.equal(calls[0].context, '', 'the first caption has no previous line')
  assert.equal(calls[1].context, '上一句：修正1', 'the previous refined line is the context')
  assert.equal(calls[2].lang, 'auto', 'an auto caption sends no language hint')
  // 0.2 s of padding on each side, clamped to the recording.
  assert.equal(calls[0].samples, Math.round(2.2 * 16000), 'padding extends the span, clamped at the recording start')
  assert.equal(calls[1].samples, Math.round(2.4 * 16000))
  assert.equal(segments.length, 3)
  assert.ok(
    segments.every(segment => segment.source === 'mic'),
    'segments stay on their track',
  )
  assert.deepEqual(progress, [1 / 3, 2 / 3, 1], 'progress advances per caption')

  // A recording too short to hold even the padded span asks nothing.
  calls.length = 0
  const none = await refineCaptions({
    recognizer,
    samples: new Float32Array(800), // 50 ms
    captions: [{ id: 's0001', t0: 0, t1: 0.02, text: '太短', lang: 'zh' }],
  })
  assert.equal(calls.length, 0, 'a span under 100 ms is skipped without a request')
  assert.deepEqual(none, [])

  // ── attaching: identical text is not a refinement; a wild ratio is dropped; CJK spacing is closed ──
  const same = [{ id: 's0001', t0: 0, t1: 2, text: '原文一' }]
  assert.equal(assignRefined(same, [{ t0: 0, t1: 2, text: '原文一' }]).changed, 0)
  assert.equal(same[0].refined, undefined)

  const corrected = [{ id: 's0001', t0: 0, t1: 2, text: '原文一' }]
  assert.equal(assignRefined(corrected, [{ t0: 0, t1: 2, text: '今天开会讨论方案' }]).changed, 1)
  assert.equal(corrected[0].refined, '今天开会讨论方案')

  // The recogniser's CJK spacing and half-width punctuation are normalised on the way out.
  const spaced = await refineCaptions({
    recognizer: { transcribe: async () => ({ text: '今 天 开 会,可 以 吗?' }) },
    samples: new Float32Array(16000 * 3),
    captions: [{ id: 's0001', t0: 0, t1: 2, text: '原文一' }],
  })
  assert.equal(spaced[0].text, '今天开会，可以吗？')

  const wild = [{ id: 's0001', t0: 0, t1: 2, text: '原文一' }]
  assert.equal(
    assignRefined(wild, [{ t0: 0, t1: 2, text: '这是一段远远长于原文好几倍所以会被比例门限丢弃的文本内容' }]).changed,
    0,
  )
  const tiny = [{ id: 's0001', t0: 0, t1: 2, text: '这是一段足够长的原文用来测试过短的二遍结果会被丢弃的情况' }]
  assert.equal(assignRefined(tiny, [{ t0: 0, t1: 2, text: '短' }]).changed, 0)

  // A segment never attaches across tracks.
  const tracks = [
    { id: 's0001', t0: 0, t1: 2, text: 'mic', source: 'mic' },
    { id: 's0002', t0: 0, t1: 2, text: 'remote', source: 'remote' },
  ]
  assert.equal(assignRefined(tracks, [{ t0: 0, t1: 2, text: '远端修正文本内容较长', source: 'remote' }]).changed, 1)
  assert.equal(tracks[0].refined, undefined)
  assert.equal(tracks[1].refined, '远端修正文本内容较长')

  // ── the hallucination filter still catches subtitle-corpus boilerplate ──
  assert.equal(isHallucination('字幕由某某字幕组提供'), true)
  assert.equal(isHallucination('请不吝点赞 订阅'), true)
  assert.equal(isHallucination('https://example.com'), true)
  assert.equal(isHallucination(''), true)
  assert.equal(isHallucination('大家好，今天开会。'), false)

  // A recogniser that throws for one caption fails the pass rather than silently skipping it.
  await assert.rejects(
    refineCaptions({
      recognizer: {
        transcribe: async () => {
          throw new Error('server down')
        },
      },
      samples: new Float32Array(16000),
      captions: [{ id: 's0001', t0: 0, t1: 1, text: 'x' }],
    }),
    /server down/,
  )

  console.log('refinement pass: all checks passed')
} finally {
  rmSync(models, { recursive: true, force: true })
}
