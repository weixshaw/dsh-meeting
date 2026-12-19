/** Browser-free contracts for the source modules that feed the client bundle. */
import assert from 'node:assert/strict'
import { createEngineApi, filenameFromDisposition } from '../src/client/api.js'
import { fullCaptionsStale } from '../src/client/caption-cache.js'
import * as design from '../src/client/design.js'
import {
  LANGS,
  LANG_TAGS,
  displayText,
  domKey,
  fmtElapsed,
  fmtTime,
  meetingDateLabel,
  meetingDay,
  meetingFallbackTitle,
  stripAnchors,
} from '../src/client/format.js'
import { DICT, tr } from '../src/client/i18n.js'
import { initialClientSettings } from '../src/client/initial-settings.js'
import { facetsOf, hasLibraryFilter, joinTags, meetingTitleOf, parseTags, searchParams, toggleTag } from '../src/client/metadata.js'
import {
  autoSpeakerLabel,
  captionSpeakerLabel,
  hasVoiceprintFor,
  parseSpeakerRef,
  sourceOfCaption,
  speakerKeyOf,
  speakerRefLabel,
} from '../src/client/speakers.js'
import { createTextView } from '../src/client/text-view.js'

// —— Translation resources ——
assert.deepEqual(Object.keys(DICT), ['zh', 'en', 'ja'])
const reference = Object.keys(DICT.zh).sort().join(',')
const placeholders = text =>
  [...String(text).matchAll(/\{(\w+)\}/g)]
    .map(match => match[1])
    .sort()
    .join(',')
for (const language of Object.keys(DICT)) {
  assert.equal(Object.keys(DICT[language]).sort().join(','), reference, `${language} keys differ from zh`)
  for (const key of Object.keys(DICT.zh)) {
    assert.equal(
      placeholders(DICT[language][key]),
      placeholders(DICT.zh[key]),
      `${language}.${key} placeholders differ`,
    )
    assert.equal(typeof DICT[language][key], 'string')
    assert.notEqual(DICT[language][key].trim(), '', `${language}.${key} is empty`)
  }
}
assert.equal(tr({ t: (key, value) => `${key}:${value.n}` })('caption', { n: 3 }), 'caption:3')
assert.equal(tr({})('title'), 'title', 'a missing translator falls back to the key')
// The page renders the recognition and refinement tabs before /settings answers,
// so their defaults must be present from the start.
assert.deepEqual(initialClientSettings(), {
  autoMinutes: true,
  refine: false,
  refineMaxMinutes: 30,
  refinePrompt: '',
  threads: 14,
  meetingLanguage: 'auto',
  asrEngine: 'sensevoice',
  asrBaseUrl: 'http://127.0.0.1:8000',
  asrModel: '',
  asrTimeoutSeconds: 60,
  translateTo: [],
  overlayEnabled: true,
})
assert.notEqual(initialClientSettings().translateTo, initialClientSettings().translateTo, 'each call owns its array')

// —— Design system ——
// Theme tokens only, with adaptive fallbacks: never a literal white or black,
// and never a forced dark colour scheme (the page must follow the host theme).
const serialized = JSON.stringify(design.T) + JSON.stringify(design.COLORS) + design.CSS
assert.doesNotMatch(serialized, /#fff\b|#000\b|#ffffff|#000000/i, 'no hardcoded white or black')
assert.doesNotMatch(serialized, /color-scheme/i, 'the page never forces a colour scheme')
assert.equal(design.ACCENT, '#b4533c', 'the one warm accent is a deliberate constant')
for (const token of Object.values(design.T)) {
  assert.match(token, /^var\(--dsw-/, `${token} is a DSH theme token`)
  assert.match(token, /,\s*(Canvas|AccentColor|color-mix\()/, `${token} has an adaptive fallback`)
}
assert.equal(design.SERIF.includes('Songti SC'), true, 'the serif stack covers CJK on macOS')
assert.deepEqual({ ...design.type }, { xs: 12, sm: 12.5, md: 14, lg: 17, xl: 22 })
assert.deepEqual({ ...design.mono }, { fontVariantNumeric: 'tabular-nums' })
assert.deepEqual({ ...design.space }, { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 })
// One animation, gated for reduced motion, plus the focus ring inline styles cannot express.
assert.match(design.CSS, /@keyframes dsh-meeting-pulse/)
assert.match(design.CSS, /prefers-reduced-motion: reduce/)
assert.match(design.CSS, /:focus-visible/)
assert.doesNotMatch(design.CSS, /@keyframes(?! dsh-meeting-pulse)/, 'the pulse is the only keyframe animation')
// Factories return fresh objects so a view can extend its style in place.
assert.notEqual(design.chip(), design.chip())
assert.equal(design.chip('accent').color, design.COLORS.accentText)
assert.equal(design.btnPrimary().background, design.COLORS.accentTint)
assert.equal(design.tabIdle().borderBottomColor, 'transparent')
assert.equal(design.optionStyle.background, design.T.bgOverlay, 'options follow the panel colours, not a dark palette')
// Derived colours are mixes over tokens, so they flip with the theme too.
assert.match(design.COLORS.accentTint, /^color-mix\(in srgb, #b4533c 11%, transparent\)$/)
assert.equal(design.COLORS.ins, design.T.success)
assert.equal(design.COLORS.translation, design.T.label2, 'translations use the secondary label token')

// —— Display helpers ——
assert.deepEqual(
  LANGS.map(item => item.code),
  ['zh', 'ja', 'en'],
)
assert.deepEqual(LANG_TAGS, { zh: '中', ja: '日', en: 'EN' })
assert.equal(fmtTime(0), '00:00')
assert.equal(fmtTime(65.9), '01:05')
assert.equal(fmtTime(3600), '60:00')
assert.equal(domKey('row', 'mic:1'), 'row-mic:1')
assert.equal(displayText({ text: 'raw' }), 'raw')
assert.equal(displayText({ text: 'raw', ai: { text: 'revised' } }), 'revised')
assert.equal(
  stripAnchors('<a id="s0001"></a>## 标题\n正文 <a id="x"></a>'),
  '## 标题\n正文 ',
  'only generated anchor tags are removed',
)
assert.equal(stripAnchors('a < b'), 'a < b', 'ordinary text is left untouched')

// —— Speaker identity stays scoped to its capture source ——
assert.equal(sourceOfCaption({ source: 'mic' }), 'mic')
assert.equal(sourceOfCaption({ source: 'remote' }), 'remote')
assert.equal(sourceOfCaption({ source: 'browser' }), null)
assert.equal(sourceOfCaption(null), null)
assert.equal(speakerKeyOf(null), null)
assert.equal(speakerKeyOf({ speaker: null }), null)
assert.equal(speakerKeyOf({ speaker: 2, source: 'mic' }), 'mic:2')
assert.equal(speakerKeyOf({ speaker: 2, source: 'remote' }), 'remote:2')
assert.equal(speakerKeyOf({ speaker: 2 }), '2', 'legacy single-track captions keep an unscoped key')

assert.deepEqual(parseSpeakerRef('mic:12'), { source: 'mic', speaker: 12 })
assert.deepEqual(parseSpeakerRef('remote:2'), { source: 'remote', speaker: 2 })
assert.deepEqual(parseSpeakerRef('7'), { source: null, speaker: 7 })
assert.deepEqual(parseSpeakerRef('other:3'), { source: null, speaker: 3 }, 'unknown sources are not trusted')
for (const caption of [{ speaker: 4, source: 'mic' }, { speaker: 8, source: 'remote' }, { speaker: 2 }]) {
  assert.deepEqual(parseSpeakerRef(speakerKeyOf(caption)), {
    source: sourceOfCaption(caption),
    speaker: caption.speaker,
  })
}

const t = (key, params) => `${key}${params ? `:${JSON.stringify(params)}` : ''}`
assert.equal(autoSpeakerLabel(t, 'mic', 3), 'micSpeaker:{"n":3}')
assert.equal(autoSpeakerLabel(t, 'remote', 3), 'remoteSpeaker:{"n":3}')
assert.equal(autoSpeakerLabel(t, null, 3), 'speaker:{"n":3}')
assert.equal(captionSpeakerLabel(t, { speakerName: '张三', speaker: 3, source: 'mic' }), '张三')
assert.equal(captionSpeakerLabel(t, { speaker: 3, source: 'remote' }), 'remoteSpeaker:{"n":3}')
assert.equal(speakerRefLabel(t, 'mic:3', '李四'), '李四')
assert.equal(speakerRefLabel(t, 'mic:3', ''), 'micSpeaker:{"n":3}')
assert.equal(speakerRefLabel(t, '3', null), 'speaker:{"n":3}')
assert.equal(
  hasVoiceprintFor([{ name: 'Alice', templates: [{ source: 'mic' }] }], ' alice ', 'mic'),
  true,
  'the saved badge follows the source-local voiceprint template',
)
assert.equal(
  hasVoiceprintFor([{ name: 'Alice', templates: [{ source: 'mic' }] }], 'Alice', 'remote'),
  false,
  'a microphone template does not claim a remote speaker is saved',
)
assert.equal(hasVoiceprintFor([{ name: 'Alice', templates: [] }], 'Alice', 'mic'), false)

assert.equal(
  fullCaptionsStale(
    { diarizationRev: 1, refineRev: 2, speakerNamesRev: 3 },
    { diarizationRev: 1, refineRev: 2, speakerNamesRev: 3 },
  ),
  false,
  'unchanged revisions keep the full-caption cache',
)
assert.equal(
  fullCaptionsStale(
    { diarizationRev: 1, refineRev: 2, speakerNamesRev: 3 },
    { diarizationRev: 1, refineRev: 2, speakerNamesRev: 4 },
  ),
  true,
  'renaming a speaker invalidates the full-caption cache',
)

// —— Pure transcript/minutes rendering ——
{
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() })
  const view = createTextView({
    h,
    LANGS,
    LANG_TAGS,
    domKey,
    stripAnchors,
    ACCENT: '#00f',
    TRANSLATION_COLOR: '#09f',
  })
  assert.equal(view.skippedReason(t, null), '')
  assert.equal(view.skippedReason(t, { code: 'off' }), 'reasonOff')
  assert.equal(view.skippedReason(t, { code: 'no-model' }), 'reasonNoModel')
  assert.equal(
    view.skippedReason(t, { code: 'too-long', minutes: 42, max: 30 }),
    'reasonTooLong:{"minutes":42,"max":30}',
  )
  assert.equal(view.skippedReason(t, { code: 'failed' }), 'reasonFailed')

  const translated = view.translationLines({ translations: { en: 'Hello', xx: '?', ja: 'こんにちは', zh: '你好' } })
  assert.deepEqual(
    translated.map(item => item.children[1]),
    ['?', '你好', 'こんにちは', 'Hello'],
    'known languages keep zh/ja/en order; unknown keys have no position and sort before them',
  )
  assert.deepEqual(view.translationLines({ translations: {} }), [])

  assert.equal(view.highlightMatches('no match', 'zzz'), 'no match')
  assert.equal(view.highlightMatches('hello world', ''), 'hello world')
  assert.equal(view.renderCaptionText({ text: 'plain' }, ''), 'plain')
  const revised = view.renderCaptionText(
    {
      text: '悬界芯片',
      ai: {
        text: '玄戒芯片',
        diff: [
          { op: 'eq', text: '悬' },
          { op: 'del', text: '界' },
          { op: 'ins', text: '玄戒' },
          { op: 'eq', text: '芯片' },
        ],
      },
    },
    '',
  )
  assert.equal(
    revised.some(node => node.props.style && node.props.style.textDecoration === 'line-through'),
    true,
  )
  assert.equal(
    revised.some(node => node.props.style && node.props.style.color === '#86efac'),
    true,
  )
  const highlighted = view.highlightMatches('One one ONE', 'one')
  assert.deepEqual(
    highlighted.map(item => (typeof item === 'string' ? item : `${item.props.key}:${item.children[0]}`)),
    ['m-0:One', ' ', 'm-1:one', ' ', 'm-2:ONE'],
  )

  const jumps = []
  const tree = view.renderMarkdown(
    '<a id="s0001"></a># Title [go](#s0001)\n\n## Details\n- first\n\n| A | B |\n|---|---|\n| x | y |',
    target => jumps.push(target),
  )
  assert.equal(tree.length > 0, true)
  const heading = tree.find(node => node.props.style && node.props.style.fontSize === 19)
  assert.ok(heading, 'H1 is rendered')
  assert.equal(heading.children[1].type, 'button', 'closing anchor is removed and jump link becomes a button')
  heading.children[1].props.onClick()
  assert.deepEqual(jumps, ['s0001'])
  const rendered = []
  const walk = node => {
    if (!node || typeof node !== 'object') return
    rendered.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  for (const node of tree) walk(node)
  assert.ok(
    rendered.some(node => node.props.style && node.props.style.display === 'grid'),
    'markdown table is rendered as a grid',
  )
  assert.ok(
    rendered.some(node => node.props.style && node.props.style.display === 'flex'),
    'bullet rows are rendered',
  )

  const annotated = view.renderMarkdown('- Claim 〔待核实：原因〕', () => {})
  const annotationSpans = []
  const collectSpans = node => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) collectSpans(child)
      return
    }
    if (node.type === 'span' && node.props.style?.background === 'rgba(245,158,11,.14)') annotationSpans.push(node)
    for (const child of node.children ?? []) collectSpans(child)
  }
  collectSpans(annotated)
  assert.equal(annotationSpans.length, 1, 'the inline verification annotation gets warning styling')
  assert.equal(annotationSpans[0].children[0], '〔待核实：原因〕')
}

// —— HTTP boundary ——
{
  const calls = []
  const responses = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init })
    const next = responses.shift()
    if (next instanceof Error) throw next
    return next
  }
  const response = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => (body === undefined ? Promise.reject(new SyntaxError('no json')) : body),
  })
  const api = createEngineApi({ port: 43210, token: 'test-token', fetchImpl })
  assert.equal(api.baseUrl, 'http://127.0.0.1:43210')

  responses.push(response(200, { status: 'idle' }))
  assert.deepEqual(await api.getJson('/state?full=1'), { status: 'idle' })
  assert.equal(calls[0].url, 'http://127.0.0.1:43210/state?full=1')
  assert.equal(calls[0].init.cache, 'no-store')

  responses.push(response(404, { error: 'not-found' }))
  assert.equal(await api.getJson('/missing'), null, 'non-2xx reads are indistinguishable from an absent resource')
  responses.push(new Error('offline'))
  assert.equal(await api.getJson('/state'), null, 'a transport error is contained by the read helper')

  responses.push(response(200, { started: true }))
  assert.deepEqual(await api.postAction('/diarize', { id: '20260101-000000' }), { started: true })
  assert.equal(calls.at(-1).init.method, 'POST')
  assert.equal(calls.at(-1).init.headers['content-type'], 'application/json')
  assert.equal(calls.at(-1).init.body, '{"id":"20260101-000000"}')
  responses.push(response(200, { accepted: true }))
  await api.postAction('/start')
  assert.equal(calls.at(-1).init.body, '{}', 'a missing body becomes an empty JSON object')
  responses.push(response(409, { error: 'busy' }))
  assert.equal(await api.postAction('/start', {}), null)
  responses.push(new Error('offline'))
  assert.equal(await api.postAction('/start', {}), null)

  responses.push(response(409, { error: 'busy' }))
  assert.deepEqual(await api.postJson('/start', {}), { ok: false, status: 409, data: { error: 'busy' } })
  responses.push(response(500, undefined))
  assert.deepEqual(await api.postJson('/start', {}), { ok: false, status: 500, data: {} })
  responses.push(new Error('offline'))
  assert.deepEqual(await api.postJson('/start', {}), {
    ok: false,
    status: 0,
    data: { error: 'offline' },
  })

  responses.push(response(200, { ok: true }))
  assert.deepEqual(await api.postControl('/start'), { ok: true, status: 200, data: { ok: true } })
  assert.equal(calls.at(-1).init.method, 'POST')
  assert.equal(calls.at(-1).init.body, undefined, 'control routes take their input from the query string')
  responses.push(response(503, undefined))
  assert.deepEqual(await api.postControl('/stop'), { ok: false, status: 503, data: {} })
  responses.push(new Error('offline'))
  assert.deepEqual(await api.postControl('/stop'), { ok: false, status: 0, data: { error: 'offline' } })
}

console.log('client modules: i18n, formatting, speaker keys and HTTP boundary passed')
