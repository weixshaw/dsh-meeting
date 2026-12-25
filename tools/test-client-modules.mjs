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
  meetingFallbackTitle,
  stripAnchors,
} from '../src/client/format.js'
import { DICT, tr } from '../src/client/i18n.js'
import { initialClientSettings } from '../src/client/initial-settings.js'
import {
  facetsOf,
  hasLibraryFilter,
  meetingTitleOf,
  parseTags,
  searchParams,
  toggleTag,
} from '../src/client/metadata.js'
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
import { speakerNumber, speakerOrdinals } from '../lib/speaker-labels.js'
import { captureBlocker, captureSources } from '../src/client/sources.js'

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
assert.deepEqual(
  { ...design.type },
  { xs: 12, sm: 13, md: 15, lg: 19, xl: 24 },
  'five distinct text steps, with readable body copy',
)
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
// The masthead clock and the library's date labels.
assert.equal(fmtElapsed(0), '00:00')
assert.equal(fmtElapsed(754), '12:34')
assert.equal(fmtElapsed(3723), '1:02:03', 'an hour and more grows a leading hours field')
assert.equal(fmtElapsed(-5), '00:00', 'a clock never runs backwards')
assert.deepEqual(meetingDateLabel('20261219-131500', '2026-12-19T05:15:00.000Z').fallback, false)
assert.deepEqual(meetingDateLabel('nonsense', null), { date: 'nonsense', time: '', fallback: true })
assert.equal(typeof meetingFallbackTitle('20261219-131500', null), 'string')
assert.ok(meetingFallbackTitle('20261219-131500', null).length > 0, 'an unnamed meeting gets a date-based title')

// —— Meeting metadata and library rules ——
assert.deepEqual(
  parseTags('Q3, 路线图、VAD; q3\n'),
  ['Q3', '路线图', 'VAD'],
  'full-width commas, 、, semicolons and newlines separate; duplicates ignore case',
)
assert.deepEqual(parseTags(['a', ' b ', '']), ['a', 'b'], 'an already-split list is trimmed and blank-free')
assert.deepEqual(parseTags('x'.repeat(60)), ['x'.repeat(40)], 'a tag is bounded to the engine limit')
assert.equal(parseTags(Array.from({ length: 30 }, (_, i) => `t${i}`)).length, 20, 'at most twenty tags survive')
assert.deepEqual(
  facetsOf([
    { info: { project: 'Beta', tags: ['b', 'a'] } },
    { info: { project: 'Alpha', tags: ['a'] } },
    { info: {} },
    null,
  ]),
  { projects: ['Alpha', 'Beta'], tags: ['a', 'b'] },
)
assert.equal(hasLibraryFilter({ q: '', project: '', tag: '', from: '', to: '' }), false)
assert.equal(hasLibraryFilter({ q: '  ' }), false, 'blank search text is no filter')
assert.equal(hasLibraryFilter({ q: '', tag: 'vad' }), true)
assert.equal(
  searchParams({ q: ' roadmap ', project: 'Beta', tag: '', from: '2026-12-01', to: '' }).toString(),
  'q=roadmap&project=Beta&from=2026-12-01',
)
assert.deepEqual(toggleTag({ q: '', tag: '' }, 'vad'), { q: '', tag: 'vad' })
assert.deepEqual(toggleTag({ q: '', tag: 'vad' }, 'vad'), { q: '', tag: '' }, 'pressing the active tag clears it')
assert.equal(meetingTitleOf({ info: { title: 'Own' }, title: 'Heading' }), 'Own', "the user's title wins")
assert.equal(meetingTitleOf({ title: 'Heading' }, 'fallback'), 'Heading')
assert.equal(meetingTitleOf({}, 'fallback'), 'fallback')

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
assert.equal(autoSpeakerLabel(t, 'mic', 3), 'speakerNumbered:{"n":3}')
assert.equal(autoSpeakerLabel(t, 'remote', 3), 'speakerNumbered:{"n":3}', 'the track is not part of the label')
assert.equal(autoSpeakerLabel(t, null, 3), 'speakerNumbered:{"n":3}')
const crossTrack = [
  { id: 's1', source: 'remote', speaker: 1 },
  { id: 's2', source: 'mic', speaker: 1 },
  { id: 's3', source: 'mic', speaker: 2 },
  { id: 's4', source: 'mic', speaker: 1 },
]
const numbers = speakerOrdinals(crossTrack)
assert.equal(speakerNumber(crossTrack[0], numbers), 1, 'remote speaker 1 is the first voice')
assert.equal(speakerNumber(crossTrack[1], numbers), 2, 'microphone speaker 1 is the next distinct voice')
assert.equal(speakerNumber(crossTrack[2], numbers), 3, 'the next microphone speaker gets the next global number')
assert.equal(captionSpeakerLabel(t, { speaker: 1, source: 'mic' }, numbers), 'speakerNumbered:{"n":2}')
assert.equal(captionSpeakerLabel(t, { speakerName: '张三', speaker: 1, source: 'mic' }, numbers), '张三')
assert.equal(speakerRefLabel(t, 'mic:1', '', numbers), 'speakerNumbered:{"n":2}')
assert.equal(speakerRefLabel(t, 'mic:1', '李四', numbers), '李四')
const tracks = speakerOrdinals([{ source: 'remote' }, { source: 'mic' }])
assert.equal(speakerNumber({ source: 'remote' }, tracks), 1, 'an unseparated track also gets a neutral speaker number')
assert.equal(speakerNumber({ source: 'mic' }, tracks), 2)
assert.equal(speakerRefLabel(t, '3', null), 'speakerNumbered:{"n":3}')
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
assert.equal(
  fullCaptionsStale({ dir: 'meeting-1', count: 300 }, { dir: 'meeting-1', count: 299 }),
  true,
  'removing a live caption invalidates the full-caption cache',
)
assert.equal(
  fullCaptionsStale({ dir: 'meeting-1', count: 299 }, { dir: 'meeting-2', count: 1 }),
  false,
  'a different meeting has its own cache',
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
    theme: design.COLORS,
    type: design.type,
    serif: design.SERIF,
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
  assert.equal(
    translated[0].props.style.color,
    design.COLORS.translation,
    'translations use the secondary label colour',
  )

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
    revised.some(node => node.props.style && node.props.style.color === design.COLORS.del),
    true,
    'a deletion uses the error token',
  )
  assert.equal(
    revised.some(node => node.props.style && node.props.style.color === design.COLORS.ins),
    true,
    'an insertion uses the success token',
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
  const heading = tree.find(node => node.props.style && node.props.style.fontSize === design.type.xl)
  assert.ok(heading, 'H1 is rendered at the display size')
  assert.equal(heading.props.style.fontFamily, design.SERIF, 'headings are set in the serif stack')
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
  assert.ok(
    rendered.some(node => node.props.style && node.props.style.lineHeight === 1.7),
    'minutes body copy reads at 1.7',
  )

  const annotated = view.renderMarkdown('- Claim 〔待核实：原因〕', () => {})
  const annotationSpans = []
  const collectSpans = node => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) collectSpans(child)
      return
    }
    if (node.type === 'span' && node.props.style?.background === design.COLORS.annotationBg) annotationSpans.push(node)
    for (const child of node.children ?? []) collectSpans(child)
  }
  collectSpans(annotated)
  assert.equal(annotationSpans.length, 1, 'the inline verification annotation gets warning styling')
  assert.equal(annotationSpans[0].children[0], '〔待核实：原因〕')
}

// —— Capture preflight ——
assert.equal(captureBlocker({ micEnabled: true, remoteMeeting: true, remoteStatus: 'starting' }), null)
assert.equal(captureBlocker({ micEnabled: false, remoteMeeting: true, remoteStatus: 'starting' }), 'system-starting')
assert.equal(captureBlocker({ micEnabled: false, remoteMeeting: true, remoteStatus: 'failed' }), 'system-failed')
assert.equal(captureBlocker({ micEnabled: false, remoteMeeting: true, remoteStatus: 'off' }), 'system-not-ready')
assert.equal(captureBlocker({ micEnabled: false, remoteMeeting: true, remoteStatus: 'ready' }), null)
assert.equal(captureBlocker({ micEnabled: false, remoteMeeting: false }), 'no-source')
assert.deepEqual(captureSources({ micEnabled: false, remoteMeeting: true, remoteReady: false }).sources, [])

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

  // Library search: the filters become a query string and the bearer rides in a header.
  responses.push(response(200, { meetings: [{ id: 'a' }], facets: { projects: [], tags: [] } }))
  assert.deepEqual(await api.searchMeetings({ q: ' roadmap ', project: 'Beta', tag: '', from: '', to: '' }), {
    meetings: [{ id: 'a' }],
    facets: { projects: [], tags: [] },
  })
  assert.equal(calls.at(-1).url, 'http://127.0.0.1:43210/meetings/search?q=roadmap&project=Beta')
  assert.equal(calls.at(-1).init.headers.authorization, 'Bearer test-token')
  assert.equal(calls.at(-1).url.includes('test-token'), false, 'the capability never appears in a URL')
  responses.push(response(404, { error: 'no-such-meeting' }))
  assert.equal(await api.searchMeetings({ q: 'x' }), null, 'a refused search is "not available"')

  // Meeting metadata: a PATCH with the id and only the changed fields.
  responses.push(
    response(200, { ok: true, info: { title: 'Named', project: '', tags: [], notes: '', updatedAt: 'x' } }),
  )
  const patched = await api.patchMeetingInfo({ id: '20261219-131500', title: 'Named', tags: ['a'] })
  assert.equal(patched.ok, true)
  assert.equal(calls.at(-1).init.method, 'PATCH')
  assert.equal(calls.at(-1).url, 'http://127.0.0.1:43210/meetings/info')
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { id: '20261219-131500', title: 'Named', tags: ['a'] })
  responses.push(response(409, { error: 'meeting-busy' }))
  assert.deepEqual(await api.patchMeetingInfo({ id: 'x', notes: 'n' }), {
    ok: false,
    status: 409,
    data: { error: 'meeting-busy' },
  })

  // Recognition probe: the engine answers 200 with ok:false for a failed test, so the body decides.
  responses.push(response(200, { ok: false, error: 'ECONNREFUSED', ms: 12 }))
  const failedProbe = await api.testRecognition({ baseUrl: 'http://127.0.0.1:9', model: '' })
  assert.equal(failedProbe.ok, true, 'the HTTP status is 200 even when the probe fails')
  assert.equal(failedProbe.data.ok, false, 'the payload carries the failure')
  assert.equal(calls.at(-1).init.method, 'POST')
  assert.equal(calls.at(-1).url, 'http://127.0.0.1:43210/recognition/test')
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { baseUrl: 'http://127.0.0.1:9', model: '' })

  // Downloads: a Blob handed to an <a download>, named from Content-Disposition.
  const downloaded = []
  globalThis.document = {
    body: { appendChild() {}, removeChild() {} },
    createElement: () => ({
      set href(value) {},
      set download(value) {
        downloaded.push(value)
      },
      set rel(value) {},
      click() {},
      remove() {},
    }),
  }
  const revoked = []
  const realCreateUrl = globalThis.URL.createObjectURL
  const realRevokeUrl = globalThis.URL.revokeObjectURL
  globalThis.URL.createObjectURL = () => 'blob:meeting'
  globalThis.URL.revokeObjectURL = url => revoked.push(url)
  responses.push({
    ok: true,
    status: 200,
    blob: async () => ({ size: 3 }),
    headers: {
      get: name =>
        name === 'content-disposition' ? 'attachment; filename="x.md"; filename*=UTF-8\'\'%E5%91%A8%E4%BC%9A.md' : null,
    },
  })
  assert.deepEqual(await api.exportMeeting('20261219-131500', 'md'), { ok: true, filename: '周会.md' })
  assert.equal(calls.at(-1).url, 'http://127.0.0.1:43210/meetings/export?id=20261219-131500&format=md')
  assert.equal(calls.at(-1).init.headers.authorization, 'Bearer test-token')
  assert.deepEqual(downloaded, ['周会.md'], 'the anchor takes the UTF-8 file name')
  responses.push({
    ok: true,
    status: 200,
    blob: async () => ({ size: 3 }),
    headers: { get: () => '' },
  })
  assert.deepEqual(
    await api.exportMeeting('20261219-131500/recut', 'json'),
    { ok: true, filename: '20261219-131500-recut.json' },
    'without a header the fallback name is sanitised',
  )
  responses.push(response(404, { error: 'no-such-meeting' }))
  assert.deepEqual(await api.exportMeeting('missing', 'txt'), { ok: false, error: 'no-such-meeting' })
  responses.push(new Error('offline'))
  assert.deepEqual(await api.download('/meetings/export', 'x'), { ok: false, error: 'offline' })
  delete globalThis.document
  globalThis.URL.createObjectURL = realCreateUrl
  globalThis.URL.revokeObjectURL = realRevokeUrl
  assert.deepEqual(revoked, [], 'the object URL is revoked only after the browser has taken it')
}

// Content-Disposition parsing prefers the UTF-8 form and tolerates a plain quoted name.
assert.equal(
  filenameFromDisposition('attachment; filename="a_b.md"; filename*=UTF-8\'\'%E5%91%A8%E4%BC%9A.md'),
  '周会.md',
)
assert.equal(filenameFromDisposition('attachment; filename="weekly.md"'), 'weekly.md')
assert.equal(filenameFromDisposition('attachment; filename=plain.txt'), 'plain.txt')
assert.equal(
  filenameFromDisposition("attachment; filename*=UTF-8''%E0%A4%A"),
  '',
  'a broken escape with no plain name yields nothing, so the caller uses its fallback',
)
assert.equal(filenameFromDisposition(''), '')
assert.equal(filenameFromDisposition(null), '')

console.log('client modules: i18n, design, formatting, metadata, speaker keys and HTTP boundary passed')
