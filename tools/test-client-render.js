/**
 * Renders the meeting page once with a minimal React stand-in, so a broken page
 * (a typo in a render path, a hook out of order, a missing element) fails here
 * instead of in the browser.
 *
 *   node tools/test-client-render.js
 *
 * It walks the element tree the page returns and clicks what a user would click:
 * the settings dialog, its recognition and translate tabs, the retranslate
 * button, and the meeting library (search, a row's export menu, the metadata
 * editor). The engine is a fake `/state` payload, so both new paths (a job in
 * progress, and lines that are missing a translation) are exercised.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

// —— A React small enough for one pass over the page ——
const hooks = { cursor: 0, states: [], refs: [], effects: [], ran: new Set(), cleanups: [] }
const React = {
  Fragment: 'Fragment',
  // Function components are rendered inline, so the tree this test walks is the
  // one React would have produced. `React.memo` wrappers ({ $$typeof, type })
  // are unwrapped first. Views hold no hooks, so invoking one leaves the hook
  // cursor alone; a view that called a hook would corrupt the caller's order.
  createElement: (type, props, ...children) => {
    const component = typeof type === 'function' ? type : type && type.$$typeof ? type.type : null
    if (typeof component === 'function') return component({ ...props, children })
    return { type, props: props ?? {}, children }
  },
  useState(initial) {
    const index = hooks.cursor++
    if (!(index in hooks.states)) hooks.states[index] = typeof initial === 'function' ? initial() : initial
    return [
      hooks.states[index],
      next => {
        hooks.states[index] = typeof next === 'function' ? next(hooks.states[index]) : next
      },
    ]
  },
  useEffect(fn) {
    hooks.effects[hooks.cursor++] = fn
  },
  useCallback: fn => {
    hooks.cursor++
    return fn
  },
  useMemo: fn => {
    hooks.cursor++
    return fn()
  },
  useRef(initial) {
    const index = hooks.cursor++
    if (!(index in hooks.refs)) hooks.refs[index] = { current: initial }
    return hooks.refs[index]
  },
  useLayoutEffect: () => {
    hooks.cursor++
  },
}

const engineState = {
  status: 'idle',
  dir: 'C:\\meetings\\20261210-130000',
  startedAt: '2026-12-10T05:00:00.000Z',
  count: 3,
  captions: [
    { id: 's0001', seq: 1, t0: 0, t1: 3, text: 'First line', lang: 'en', translations: { zh: '第一行' } },
    { id: 's0002', seq: 2, t0: 4, t1: 6, text: 'Second line', lang: 'en', translations: {} },
    { id: 's0003', seq: 3, t0: 7, t1: 9, text: 'Third line', lang: 'en', translations: { zh: '第三行' } },
  ],
  tracks: ['mic'],
  // The fork's contract: refinement is gated by `refine` from /state; `whisper` is gone.
  refine: true,
  recognition: { engine: 'sensevoice', ready: true, reason: null, baseUrl: '', model: '' },
  translateTo: ['zh'],
  translateModel: 'auto',
  translateEffort: 'off',
  translateContext: 2,
  retranslateModel: 'auto',
  retranslateEffort: 'auto',
  retranslateBudget: 8000,
  translation: { targets: ['zh'], mode: 'off', pending: 0, waiting: 0, missing: 1, failed: 0, failedItems: [] },
  retranslate: {
    active: false,
    dir: 'C:\\meetings\\20261210-130000',
    total: 3,
    done: 2,
    failed: 0,
    failedItems: [],
    langs: ['zh'],
    budget: 8000,
    rev: 4,
  },
  llmRoutes: [{ provider: 'fake', model: 'fake-model', name: 'Fake' }],
  diarizationRev: 0,
  transcript: true,
}

const settingsPayload = {
  translateTo: ['zh'],
  translateModel: 'auto',
  translateEffort: 'off',
  translateContext: 2,
  retranslateModel: 'auto',
  retranslateEffort: 'auto',
  retranslateBudget: 8000,
  minutesModel: 'auto',
  minutesEffort: 'auto',
  minutesLanguage: 'auto',
  meetingsDir: '',
  autoMinutes: false,
  refine: false,
  refineMaxMinutes: 30,
  refinePrompt: '',
  threads: 14,
  meetingLanguage: 'auto',
  asrEngine: 'sensevoice',
  asrBaseUrl: 'http://127.0.0.1:8000',
  asrModel: '',
  asrTimeoutSeconds: 60,
  overlayEnabled: true,
  overlayScale: 1,
  overlayDrag: false,
  overlayLines: 3,
  expectedSpeakers: 0,
}

// The original owns a re-cut child, addressed as `<id>/recut`; the library list
// contains only the original, and the action bar's pair buttons carry the switch.
const originalId = '20261210-130000'
const recutId = `${originalId}/recut`
const wideId = '20261209-090000'
const wideMinutes =
  '# 分栏测试\n\n## [速览](#s0001)\n\n一句话总结。〔资料编号〕\n\n## [会议要点](#s0002)\n\n### [00:00 开场](#s0002)\n\n- 开场白。\n\n## 关键指标\n\n| 指标 | 数值 | 依据 |\n| --- | --- | --- |\n| 预算 | 100 万 〔待核实：单位〕 | 00:02 |\n\n## 待确认\n\n- 待定。〔Needs review: Date〕\n\n依据见[这里是引用](#s0002)。\n'
const meetingList = [
  {
    id: originalId,
    info: { title: '', project: 'Roadmap', tags: ['q3', 'vad'], notes: '', updatedAt: null },
    startedAt: '2026-12-10T05:00:00.000Z',
    durationSeconds: 9,
    captions: 3,
    minutes: false,
    recutMinutes: true,
    title: 'Weekly progress sync',
    refined: false,
    diarization: false,
    recutOf: null,
    recutId,
  },
  {
    id: wideId,
    info: {
      title: '分栏测试',
      project: '',
      tags: ['路演', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7'],
      notes: '',
      updatedAt: null,
    },
    startedAt: '2026-12-09T09:00:00.000Z',
    durationSeconds: 9,
    captions: 3,
    minutes: true,
    recutMinutes: false,
    title: '分栏测试',
    refined: false,
    diarization: false,
    recutOf: null,
    recutId: null,
  },
]
const searchHits = [
  {
    ...meetingList[0],
    matches: 1,
    snippet: '…the weekly sync covered the roadmap and the vad model…',
  },
]
const recutCaptions = [{ id: 'r0001', seq: 1, t0: 0, t1: 5, text: 'Re-cut first line', lang: 'en', translations: {} }]
const recutAudit = {
  schema: 1,
  status: 'partial',
  stale: false,
  counts: { total: 2, verified: 1, pending: 1, repaired: 1 },
  claims: [
    { id: 'c001', status: 'verified', text: 'Verified item' },
    {
      id: 'c002',
      status: 'pending',
      text: 'Pending budget claim',
      verdict: { status: 'partial', reason: 'reasonPending' },
    },
  ],
}
const detailFor = id =>
  id === recutId
    ? {
        meeting: { id, recutOf: originalId, recutId: null },
        captions: recutCaptions,
        minutes:
          '# Recut minutes\n\n## Summary\n\n- Verified item [00:00](#r0001)\n- Pending budget claim [00:00](#r0001) 〔待核实：reasonPending〕\n',
        audit: recutAudit,
      }
    : id === originalId
      ? { meeting: { id, recutOf: null, recutId }, captions: engineState.captions, minutes: '' }
      : id === wideId
        ? {
            meeting: {
              id,
              recutOf: null,
              recutId: null,
              title: '分栏测试',
              startedAt: '2026-12-09T09:00:00.000Z',
              durationSeconds: 9,
              info: { title: '分栏测试', project: '', tags: ['路演'], notes: '' },
            },
            captions: [
              { id: 's0001', seq: 1, t0: 0, t1: 3, text: 'First line', lang: 'en', translations: {} },
              { id: 's0002', seq: 2, t0: 4, t1: 6, text: 'Second line', lang: 'en', translations: {} },
              { id: 's0003', seq: 3, t0: 7, t1: 9, text: 'Third line', lang: 'en', translations: {} },
            ],
            turns: [
              {
                id: 't0001',
                source: 'mic',
                speaker: null,
                name: null,
                t0: 0,
                t1: 3,
                count: 1,
                text: 'First line',
                captionIds: ['s0001'],
                translations: {},
              },
              {
                id: 't0002',
                source: 'mic',
                speaker: null,
                name: null,
                t0: 4,
                t1: 6,
                count: 1,
                text: 'Second line',
                captionIds: ['s0002'],
                translations: {},
              },
              {
                id: 't0003',
                source: 'mic',
                speaker: null,
                name: null,
                t0: 7,
                t1: 9,
                count: 1,
                text: 'Third line',
                captionIds: ['s0003'],
                translations: {},
              },
            ],
            minutes: wideMinutes,
            audit: null,
            notes: '旧笔记：先记下估值',
            qa: [{ qid: 'q1', q: '估值多少？', a: '10.06 亿 [s0001]', at: 1, pending: false }],
          }
        : null

const fetchCalls = []
const fetchBodies = []
const fetchHeaders = []
let heldRecut = null
/** A deliberately pending meeting-detail response, to observe the page mid-refresh. */
let heldDetail = null
/** The next settings save fails once with this engine error, then succeeds again. */
let settingsFailNext = false
/** What a refused `/start` answers; null accepts the start. */
let startAnswer = null
/** While set, `/meetings/search` refuses instead of answering. */
let searchFails = false
/** What the recognition probe answers; the test switches it between a hit and a miss. */
let recognitionAnswer = {
  ok: true,
  models: [
    { id: 'qwen3-asr', model_type: 'audio_stt' },
    { id: 'qwen3', model_type: 'llm' },
  ],
  picked: 'qwen3-asr',
  ms: 184,
}
const fakeFetch = async (url, options = {}) => {
  const path = String(url).replace(/^http:\/\/127\.0\.0\.1:\d+/, '')
  fetchCalls.push(`${options.method ?? 'GET'} ${path}`)
  fetchHeaders.push({ path, authorization: options.headers?.authorization ?? null })
  if (options.body) fetchBodies.push({ path, body: options.body })
  const json = value => ({ ok: true, status: 200, json: async () => value })
  if (path === '/dsh-meeting/token') return json({ token: 'render-token' })
  if (path.includes('/clip?')) {
    const query = new URLSearchParams(path.split('?')[1])
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(44 + (Number(query.get('t1')) - Number(query.get('t0'))) * 32000),
    }
  }
  if (path === '/recut' && heldRecut) {
    const hold = heldRecut
    await hold.promise
    return json(hold.payload)
  }
  if (path.startsWith('/state') || path.startsWith('/captions')) return json(engineState)
  if (path === '/start' && startAnswer) {
    const code = startAnswer
    startAnswer = null
    return { ok: false, status: 409, json: async () => ({ error: code }) }
  }
  if (path.startsWith('/settings')) {
    if ((options.method ?? 'GET') !== 'GET' && settingsFailNext) {
      settingsFailNext = false
      return { ok: false, status: 500, json: async () => ({ error: 'bad-setting' }) }
    }
    if ((options.method ?? 'GET') !== 'GET' && options.body) Object.assign(settingsPayload, JSON.parse(options.body))
    return json(settingsPayload)
  }
  if (path === '/voiceprints') {
    return json({
      profiles: [{ id: 'profile-1', name: 'Alice', templates: [{ source: 'mic', seconds: 6, updatedAt: 1 }] }],
    })
  }
  if (path === '/meetings') return json({ meetings: meetingList })
  if (path.startsWith('/meetings/search')) {
    if (searchFails) return { ok: false, status: 503, json: async () => ({}) }
    return json({ meetings: searchHits, facets: { projects: ['Roadmap'], tags: ['q3', 'vad'] } })
  }
  if (path.startsWith('/meetings/export')) {
    return {
      ok: true,
      status: 200,
      blob: async () => ({ size: 10 }),
      headers: {
        get: name =>
          name === 'content-disposition' ? 'attachment; filename="weekly.md"; filename*=UTF-8\'\'weekly.md' : null,
      },
    }
  }
  if (path === '/meetings/info') {
    const { id, ...patch } = JSON.parse(options.body)
    const item = meetingList.find(meeting => meeting.id === id)
    if (!item) return { ok: false, status: 404, json: async () => ({ error: 'no-such-meeting' }) }
    item.info = { ...item.info, ...patch }
    if (patch.title) item.title = patch.title
    return json({ ok: true, info: item.info })
  }
  if (path === '/recognition/test') return json(recognitionAnswer)
  if (path.startsWith('/meetings/')) {
    if (heldDetail && heldDetail.path === path) {
      const hold = heldDetail
      await hold.promise
    }
    const detail = detailFor(decodeURIComponent(path.slice('/meetings/'.length)))
    return detail ? json(detail) : { ok: false, status: 404, json: async () => ({ error: 'no-such-meeting' }) }
  }
  if (path === '/minutes/cancel') return json({ cancelling: true })
  if (path.startsWith('/minutes')) return json({ minutes: '', dir: engineState.dir })
  if (path.startsWith('/speakers/registry')) return json({ names: [] })
  // A pasted image: the engine stores it and answers the asset name.
  if (path === '/notes/image') return json({ ok: true, name: 'notes-assets/pasted-1.png' })
  return json({})
}

const audioContexts = []
globalThis.AudioContext = class {
  constructor() {
    this.currentTime = 0
    this.destination = {}
    this.nodes = []
    this.closed = 0
    audioContexts.push(this)
  }
  async resume() {}
  async close() {
    this.closed++
  }
  async decodeAudioData(data) {
    return { duration: (data.byteLength - 44) / 32000 }
  }
  createBufferSource() {
    const node = {
      playbackRate: { value: 1 },
      connect() {},
      start() {
        this.started = true
      },
      stop() {},
    }
    this.nodes.push(node)
    return node
  }
}
globalThis.fetch = fakeFetch
globalThis.WebSocket = undefined
globalThis.window = {
  __ModuleLoader__: {
    load({ factory }) {
      globalThis.__meetingModule = factory(name => (name === 'react' ? React : {}))
    },
  },
  addEventListener() {},
  removeEventListener() {},
  innerWidth: 1400,
  location: { href: 'http://127.0.0.1:9316' },
}
// Capture what "Copy minutes" writes so the test can check that inline
// annotations and transcript links survive the clipboard round trip.
const copied = []
Object.defineProperty(globalThis, 'navigator', {
  value: {
    clipboard: {
      writeText: async text => {
        copied.push(text)
      },
    },
  },
  configurable: true,
})
// A document just real enough for the injected stylesheet and the export anchor.
const documentIds = new Map()
const playbackScrolls = []
for (const id of ['s0001', 's0002', 's0003']) {
  documentIds.set('mtg-' + id, { scrollIntoView: options => playbackScrolls.push({ id, options }) })
}
const downloads = []
const anchors = []
globalThis.document = {
  head: {
    appendChild(node) {
      documentIds.set(node.id, node)
    },
    removeChild(node) {
      documentIds.delete(node.id)
    },
  },
  body: { appendChild() {}, removeChild() {} },
  getElementById: id => documentIds.get(id) ?? null,
  querySelector: () => null,
  createElement: () => {
    const anchor = {
      id: '',
      textContent: '',
      href: '',
      download: '',
      rel: '',
      click() {},
      remove() {},
      parentNode: null,
    }
    anchors.push(anchor)
    return anchor
  },
}
const realCreateUrl = globalThis.URL.createObjectURL
const realRevokeUrl = globalThis.URL.revokeObjectURL
globalThis.URL.createObjectURL = blob => {
  downloads.push(blob)
  return 'blob:meeting-export'
}
globalThis.URL.revokeObjectURL = () => {}

// Load the bundle exactly as the page does.
const source = readFileSync(join(ROOT, 'client.js'), 'utf8')
new Function(source)()
const loaded = globalThis.__meetingModule
assert.ok(loaded, 'the bundle registered itself')

const registrations = []
const disposers = []
const ctx = {
  effect(fn) {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
  },
  slots: {
    register(spec, component) {
      registrations.push({ spec, component })
    },
  },
  locale: {
    register: () => () => {},
    bind: () => (key, params) => {
      // The page's dictionaries are not loaded here: a call renders as its key,
      // followed by the values it interpolated, so a notice built from two keys
      // (a template and the reason it names) shows both in the tree.
      const template = String(key)
      const values = params
        ? Object.values(params)
            .filter(value => value !== undefined)
            .map(String)
        : []
      const interpolated = template.replace(/\{(\w+)\}/g, (_, name) =>
        params[name] === undefined ? '' : String(params[name]),
      )
      const extra = values.filter(value => value && !interpolated.includes(value))
      return [interpolated, ...extra].filter(Boolean).join(' ')
    },
  },
}
loaded.apply(ctx)

const page = registrations.find(entry => entry.spec.name === 'main')
assert.ok(page && typeof page.component === 'function', 'the meeting page is registered')

// A call renders as its key plus the values it interpolated, so a notice built
// from a template and a second key (the reason it names) shows both in the tree.
const t = (key, params) => {
  if (!params) return key
  const interpolated = String(key).replace(/\{(\w+)\}/g, (_, name) =>
    params[name] === undefined ? '' : String(params[name]),
  )
  // Only string values are appended: a reason is another key's name and must be
  // visible, while a count (`{n}`) would only blur labels other checks match on.
  const extra = Object.values(params).filter(
    value => typeof value === 'string' && value !== '' && !interpolated.includes(value),
  )
  return [interpolated, ...extra].filter(Boolean).join(' ')
}

const render = () => {
  hooks.cursor = 0
  return page.component({ t })
}

const walk = (node, visit) => {
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (typeof node !== 'object') return
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

const textOf = node => {
  const parts = []
  const collect = value => {
    if (value === null || value === undefined || typeof value === 'boolean') return
    if (Array.isArray(value)) {
      for (const child of value) collect(child)
      return
    }
    if (typeof value === 'string' || typeof value === 'number') {
      parts.push(String(value))
      return
    }
    if (typeof value !== 'object') return
    for (const child of value.children ?? []) collect(child)
  }
  collect(node)
  return parts.join(' ')
}

const buttons = tree => {
  const found = []
  walk(tree, node => {
    if (node.type === 'button') found.push(node)
  })
  return found
}

const meetingCheckboxes = tree => {
  const found = []
  walk(tree, node => {
    if (node.type === 'input' && node.props?.['aria-label'] === 'selectMeeting') found.push(node)
  })
  return found
}

/** Form controls by attribute: `placeholder`, `aria-label`, `type`, `name`. */
const playingLines = tree => {
  const lines = []
  walk(tree, node => {
    if (node.props?.['data-playing'] === 'true') lines.push(textOf(node))
  })
  return lines
}

const followPlayback = () => {
  for (const effect of hooks.effects) {
    if (
      typeof effect === 'function' &&
      String(effect).includes('activeId') &&
      (String(effect).includes('scrollIntoView') || String(effect).includes('scrollTranscriptTo'))
    )
      effect()
  }
}

const controls = (tree, predicate) => {
  const found = []
  walk(tree, node => {
    if (node.type === 'input' || node.type === 'select' || node.type === 'textarea') {
      if (predicate(node)) found.push(node)
    }
  })
  return found
}

const runEffects = () => {
  for (let index = 0; index < hooks.effects.length; index++) {
    if (hooks.ran.has(index)) continue
    hooks.ran.add(index)
    const cleanup = hooks.effects[index]?.()
    if (typeof cleanup === 'function') hooks.cleanups.push(cleanup)
  }
}

const settle = async () => {
  for (let pass = 0; pass < 3; pass++) {
    runEffects()
    await new Promise(resolve => setTimeout(resolve, 30))
  }
}

/**
 * Re-run every effect once. The stub runs an effect once per hook index, which
 * is enough for the page except where only an effect's timer can advance state
 * (the library's 250 ms search debounce): there the chain needs a second pass.
 */
const settleAll = async () => {
  hooks.ran.clear()
  await settle()
}

const change = (control, value) => {
  assert.ok(control, 'the control exists')
  assert.equal(typeof control.props.onChange, 'function', 'the control reacts to change')
  control.props.onChange({ target: { value, checked: value } })
}

const click = (tree, label) => {
  const all = buttons(tree)
  // An exact match first: "retranslate" must not pick "retranslateCancel".
  const button =
    all.find(item => textOf(item).trim() === label) ?? all.find(item => textOf(item).trim().includes(label))
  assert.ok(
    button,
    `expected a button labelled ${JSON.stringify(label)} (have: ${all.map(item => textOf(item).trim()).join(' | ')})`,
  )
  assert.equal(typeof button.props.onClick, 'function', `the ${label} button is clickable`)
  button.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 0, bottom: 0 }) }, target: {} })
  return button
}

let failure = null
try {
  let tree = render()
  await settle()
  tree = render()

  // The transcript renders, including the lines and their translations.
  const transcriptText = textOf(tree)
  assert.ok(transcriptText.includes('First line'), 'the transcript shows the captions')
  assert.ok(transcriptText.includes('第一行'), 'the transcript shows the translations')
  for (const key of ['quickSourceMic', 'quickSourceSystem', 'quickSourceBoth', 'quickModelLabel', 'quickOverlay'])
    assert.ok(transcriptText.includes(key), `quick setting ${key} is visible without opening Settings`)
  assert.ok(transcriptText.includes('overlayStandby'), 'the footer explains that floating captions wait for recording')
  const discovery = controls(
    tree,
    node => node.type === 'select' && node.props?.['aria-label'] === 'quickModelLabel',
  )[0]
  assert.ok(discovery, 'the quick bar offers a direct recognition-model selector')
  const discoveredValues = []
  walk(discovery, node => {
    if (node.type === 'option') discoveredValues.push(node.props.value)
  })
  assert.ok(
    discoveredValues.includes('remote:qwen3-asr'),
    'models discovered from the configured service appear without pressing Test connection: ' +
      discoveredValues.join(','),
  )
  assert.equal(
    controls(tree, node => node.props?.['aria-label'] === 'quickMore').length,
    0,
    'More settings is a native disclosure',
  )
  assert.ok(textOf(tree).includes('quickMore'), 'the remaining model and device settings are one click away')

  // The masthead names the live meeting from the library list, shows the active
  // track and the engine, carries the quiet tabs, and injected its one stylesheet.
  const h1 = []
  walk(tree, node => {
    if (node.type === 'h2') h1.push(node)
  })
  assert.equal(h1.length, 1, 'the masthead has exactly one serif title')
  assert.equal(textOf(h1[0]).trim(), 'Weekly progress sync', 'the title comes from the meeting list summary')
  assert.ok(h1[0].props.style.fontFamily.includes('Songti SC'), 'the title is set in the serif stack')
  assert.ok(transcriptText.includes('sourceMic'), 'the active microphone track is a chip under the title')
  assert.ok(transcriptText.includes('SenseVoice'), 'the configured engine is a chip under the title')
  assert.ok(transcriptText.includes('statusReady'), 'the status line reports readiness when idle')
  const tabs = buttons(tree).filter(item => item.props?.role === 'tab' && item.props?.['aria-current'] === 'page')
  assert.deepEqual(
    tabs.map(item => textOf(item).trim()),
    ['transcript'],
    'exactly one page tab is current',
  )
  assert.equal(documentIds.has('dsh-meeting-pulse'), true, 'the pulse stylesheet was injected once')
  // The refined switch waits for refined text: nothing shows it before a second pass exists.
  const refinedToggleOf = tree =>
    buttons(tree).find(item => item.props?.['aria-pressed'] && textOf(item).trim() === 'showRefined')
  assert.equal(refinedToggleOf(tree), undefined, 'no refined switch before any caption has refined text')
  const toggleWhenRefined = () => {
    const original = engineState.captions[0].refined
    engineState.captions[0].refined = '第一行（精修）'
    tree = render()
    const toggle = refinedToggleOf(tree)
    engineState.captions[0].refined = original
    return toggle
  }
  const refinedToggle = toggleWhenRefined()
  assert.ok(refinedToggle, 'a pressed-state refined switch appears once a caption has refined text')
  assert.equal(refinedToggle.props['aria-pressed'], 'false', 'it starts off')
  tree = render()

  // The gap is offered as a manual retranslation, not as silent work.
  assert.ok(transcriptText.includes('retranslate'), 'a missing translation offers the retranslate button')

  // New captions follow the reader only while the reader sits at the tail.
  // Scrolling up must not be undone by the next caption; coming back within
  // 48 px of the end re-anchors the view.
  let scroller = null
  walk(tree, node => {
    if (node.type === 'div' && typeof node.props?.onScroll === 'function') scroller = node
  })
  assert.ok(scroller, 'the transcript scroller reports its scroll position')
  const scrollBox = scroller.props.ref
  assert.ok(scrollBox && typeof scrollBox === 'object', 'the scroller exposes its element ref')
  const listNode = { scrollTop: 0, scrollHeight: 5000, clientHeight: 400 }
  scrollBox.current = listNode
  // Let the effect run once with the real meeting on screen, so the stub (one
  // run per hook) has seen the anchor it would otherwise re-anchor from.
  tree = render()
  await settleAll()
  assert.equal(listNode.scrollTop, 5000, 'a reader at the tail is followed to the newest caption')
  const scrollTo = scrollTop => {
    listNode.scrollTop = scrollTop
    scroller.props.onScroll({ currentTarget: listNode })
  }
  const captionsBefore = engineState.captions
  engineState.captions = [
    ...captionsBefore,
    { id: 's0004', seq: 4, t0: 10, t1: 12, text: 'Fourth line', lang: 'en', translations: {} },
  ]
  scrollTo(100)
  tree = render()
  await settleAll()
  assert.equal(listNode.scrollTop, 100, 'a reader who scrolled up is not pulled to the tail by new captions')
  scrollTo(5000 - 400 - 30)
  tree = render()
  await settleAll()
  assert.equal(listNode.scrollTop, 5000, 'a reader within 48 px of the end is followed to the tail')
  // While captions keep arriving, a reader who has scrolled up is offered the
  // way back to the newest caption; a finished meeting is not nagged.
  engineState.status = 'recording'
  scrollTo(100)
  tree = render()
  await settle()
  const backToLatest = buttons(tree).find(item => item.props?.['data-back-to-latest'] === 'true')
  assert.ok(
    backToLatest && textOf(backToLatest).includes('backToLatest'),
    'while recording, the way back to the newest caption appears',
  )
  backToLatest.props.onClick()
  tree = render()
  await settle()
  assert.equal(listNode.scrollTop, 5000, 'the button returns the reader to the tail')
  assert.ok(!buttons(tree).some(item => item.props?.['data-back-to-latest'] === 'true'), 'and goes away once there')
  engineState.status = 'idle'
  scrollTo(100)
  tree = render()
  await settle()
  assert.ok(
    !buttons(tree).some(item => item.props?.['data-back-to-latest'] === 'true'),
    'a finished meeting is not offered a follow it does not have',
  )
  scrollTo(5000)
  engineState.captions = captionsBefore
  scrollBox.current = null
  tree = render()
  await settle()

  // A re-cut is a child of its original, not a library row. The action bar pair
  // carries the switch, and the re-cut is addressed by its composite id.
  assert.ok(transcriptText.includes('openRecut'), 'the current meeting offers its re-cut version')
  click(tree, 'openRecut')
  tree = render()
  await settle()
  tree = render()
  const recutText = textOf(tree)
  assert.ok(recutText.includes('Re-cut first line'), 'opening the re-cut loads its own transcript')
  assert.ok(recutText.includes('openOriginal'), 'the re-cut offers the original')
  // The bar stays simple: no refine (a second pass) and no re-cut button. Both
  // remain engine features; the reader has separation and turn grouping instead.
  const barKeys = buttons(tree)
    .map(item => item.props?.key)
    .filter(Boolean)
  assert.ok(!barKeys.includes('refine') && !barKeys.includes('recut'), 'refine and re-cut are not offered in the bar')
  assert.ok(recutText.includes('start'), 'the recorder stays available while a saved meeting is open')

  // Minutes requested while viewing the re-cut must name the re-cut, not the
  // original meeting, or the host writes the wrong directory.
  click(tree, 'minutes')
  tree = render()
  await settle()
  tree = render()
  const recutMinutesText = textOf(tree)
  assert.ok(recutMinutesText.includes('minutesPartial'), 'the verification summary distinguishes verified and pending')
  assert.ok(recutMinutesText.includes('minutesRepaired'), 'the page reports automatic citation repairs')
  assert.ok(recutMinutesText.includes('Pending budget claim'), 'pending claims remain in the minutes body')
  assert.ok(recutMinutesText.includes('reasonPending'), 'a pending claim shows its inline annotation')
  assert.ok(
    recutMinutesText.includes('Pending budget claim') && recutMinutesText.includes('〔待核实：reasonPending〕'),
    'the annotation is attached to the item in place',
  )
  // This harness shares hook slots across unrelated panes. Isolate the
  // navigation clicks so they cannot seed the settings pane's state.
  const beforeNavigation = hooks.states.slice()
  click(tree, 'minutesPendingNextShort')
  tree = render()
  const activeNote = () => {
    const active = []
    walk(render(), node => {
      if (node.props?.['data-minutes-annotation'] === 'current') active.push(textOf(node))
    })
    return active
  }
  assert.deepEqual(activeNote(), ['〔待核实：reasonPending〕'])
  hooks.states = beforeNavigation
  tree = render()
  click(tree, 'copyMinutes')
  await new Promise(resolve => setTimeout(resolve, 0))
  const copiedMinutes = copied.at(-1) ?? ''
  assert.ok(copiedMinutes.includes('Pending budget claim'), 'Copy minutes includes pending claims')
  assert.ok(copiedMinutes.includes('〔待核实：reasonPending〕'), 'Copy minutes includes the inline annotation')
  assert.ok(copiedMinutes.includes('](#r0001)'), 'Copy minutes keeps the listening links')
  click(tree, 'generateMinutes')
  await new Promise(resolve => setTimeout(resolve, 30))
  const minutesRequest = fetchBodies.find(call => call.path === '/minutes/generate')
  assert.ok(minutesRequest, 'the minutes button posts a request')
  assert.equal(JSON.parse(minutesRequest.body).id, recutId, 'the minutes request names the re-cut')
  tree = render()
  const pendingMinutesButton = buttons(tree).find(item => item.props?.key === 'generate')
  assert.ok(pendingMinutesButton, 'the clicked minutes button keeps its slot')
  assert.ok(
    textOf(pendingMinutesButton).includes('stopMinutes'),
    'the clicked minutes button becomes a stop control before the engine poll catches up',
  )
  const minutesPostsBefore = fetchBodies.filter(call => call.path === '/minutes/generate').length
  pendingMinutesButton.props.onClick({
    currentTarget: { getCurrentTarget: undefined, getBoundingClientRect: () => ({ left: 0, bottom: 0 }) },
    target: {},
  })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(
    fetchBodies.filter(call => call.path === '/minutes/generate').length,
    minutesPostsBefore,
    'the stop control does not post another generation',
  )
  assert.ok(
    fetchBodies.some(call => call.path === '/minutes/cancel'),
    'the stop control asks the engine to cancel the run',
  )
  tree = render()

  click(tree, 'openOriginal')
  tree = render()
  await settle()
  tree = render()
  click(tree, 'transcript')
  tree = render()
  await settle()
  tree = render()
  const originalText = textOf(tree)
  assert.ok(originalText.includes('First line'), 'opening the original loads its transcript')
  assert.ok(originalText.includes('openRecut'), 'the original offers the re-cut again')

  // The library: filters built from the list, a row with its badges and tags,
  // debounced full-text search with snippets, the export menu, and the metadata
  // editor with its optimistic PATCH.
  click(tree, 'library')
  tree = render()
  await settle()
  tree = render()
  const libraryText = textOf(tree)
  assert.equal(meetingCheckboxes(tree).length, 2, 'the library lists the two top-level meetings only, never the re-cut')
  assert.ok(
    libraryText.includes('Weekly progress sync'),
    'the row is titled from the minutes heading until the user names it',
  )
  assert.ok(libraryText.includes('badgeMinutes'), 'the minutes badge lights when only the re-cut has minutes')
  assert.ok(libraryText.includes('badgeRecut'), 'a meeting with a re-cut child shows the re-cut badge')
  assert.ok(libraryText.includes('#q3') && libraryText.includes('#vad'), 'tags render as chips')
  assert.ok(libraryText.includes('Roadmap'), 'the project shows on the row')
  assert.ok(libraryText.includes('00:09'), 'the duration is shown in clock form')
  const searchField = controls(tree, node => node.props?.placeholder === 'librarySearchPlaceholder')[0]
  assert.ok(searchField, 'the library has a full-text search field')
  assert.equal(controls(tree, node => node.props?.type === 'date').length, 2, 'the date range has two date inputs')
  const projectSelect = controls(
    tree,
    node => node.type === 'select' && node.props?.['aria-label'] === 'libraryProject',
  )[0]
  assert.ok(projectSelect, 'the project filter is a select built from the list')
  assert.ok(textOf(projectSelect).includes('Roadmap'), 'distinct projects become options')
  assert.ok(
    buttons(tree).some(item => item.props?.['aria-pressed'] === 'false' && textOf(item).trim() === '#vad'),
    'distinct tags are toggle chips',
  )
  assert.equal(
    buttons(tree).some(item => textOf(item).trim() === 'libraryReset'),
    false,
    'reset waits for a filter',
  )

  const tagButton = label =>
    buttons(render()).find(item => textOf(item).trim() === label && item.props['aria-pressed'] != null)
  assert.equal(tagButton('#路演'), undefined)
  click(tree, 'libraryTagsMore')
  tagButton('#路演').props.onClick()
  click(render(), 'libraryTagsLess')
  assert.equal(tagButton('#路演').props['aria-pressed'], 'true', 'folding keeps the selected tag visible')
  const dates = () => controls(render(), node => node.props?.type === 'date').map(node => node.props.value)
  click(render(), 'libraryToday')
  const [today, end] = dates()
  assert.ok(today && today === end)
  click(render(), 'libraryLast7')
  const [start, last] = dates()
  assert.equal(last, today)
  assert.equal(Date.parse(last) - Date.parse(start), 6 * 86400000)
  change(controls(render(), node => node.props?.type === 'date')[1], '2000-01-01')
  assert.ok(textOf(render()).includes('libraryDateOrder'), 'reversed dates explain how to fix the range')
  click(render(), 'libraryClearDates')
  assert.deepEqual(dates(), ['', ''])
  assert.equal(tagButton('#路演').props['aria-pressed'], 'true')
  click(render(), 'libraryReset')
  tree = render()

  // Typing debounces into one search request; a hit shows its snippet. The
  // chain (timer → state → effect) needs the stub to run effects a second time.
  const searchCallsBefore = fetchCalls.filter(call => call.includes('/meetings/search')).length
  const marks = []
  change(searchField, 'roadmap')
  tree = render()
  hooks.ran.clear()
  runEffects()
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(
    fetchCalls.filter(call => call.includes('/meetings/search')).length,
    searchCallsBefore,
    'no request before the debounce window',
  )
  await new Promise(resolve => setTimeout(resolve, 300))
  tree = render()
  await settleAll()
  tree = render()
  assert.ok(
    fetchCalls.includes('GET /meetings/search?q=roadmap'),
    `typing searches the engine (${fetchCalls.filter(call => call.includes('search')).join(', ')})`,
  )
  assert.equal(
    fetchCalls.filter(call => call.includes('/meetings/search')).length,
    searchCallsBefore + 1,
    'the debounce window produced exactly one request',
  )
  // `textOf` joins the highlighted <mark> with spaces, so compare flattened text.
  assert.ok(
    textOf(tree).replace(/\s+/g, ' ').includes('covered the roadmap and'),
    'a matching row shows its snippet with the hit marked',
  )
  assert.ok(
    buttons(tree).length > 0 &&
      (walk(tree, node => {
        if (node.type === 'mark') marks.push(node)
      }),
      marks.length === 1),
    'the query is highlighted inside the snippet',
  )
  assert.ok(
    buttons(tree).some(item => textOf(item).trim() === 'libraryReset'),
    'reset appears once a filter is active',
  )
  // A refused search is an error line, never an empty "no match".
  searchFails = true
  const projectFilter = controls(
    tree,
    node => node.type === 'select' && node.props?.['aria-label'] === 'libraryProject',
  )[0]
  change(projectFilter, 'Roadmap')
  tree = render()
  await settleAll()
  tree = render()
  await settleAll()
  tree = render()
  assert.ok(textOf(tree).includes('librarySearchFailed'), 'a refused search is reported as an error')
  assert.equal(textOf(tree).includes('libraryNoMatch'), false, 'a refused search is not shown as "no match"')
  searchFails = false
  click(tree, 'libraryReset')
  // Reset clears the field at once; the debounced query follows after its window.
  tree = render()
  hooks.ran.clear()
  runEffects()
  await new Promise(resolve => setTimeout(resolve, 300))
  tree = render()
  await settleAll()
  tree = render()
  assert.equal(
    controls(tree, node => node.props?.placeholder === 'librarySearchPlaceholder')[0].props.value,
    '',
    'reset clears the search field',
  )

  // Export: the menu offers four formats; each downloads through the bearer header.
  click(tree, 'exportMenu')
  tree = render()
  const exportToggle = buttons(tree).find(item => textOf(item).trim() === 'exportMenu')
  assert.equal(exportToggle.props['aria-expanded'], 'true', 'the export toggle is expanded')
  const exportGroups = []
  walk(tree, node => {
    if (node.props?.role === 'group' && node.props?.id === exportToggle.props['aria-controls']) exportGroups.push(node)
  })
  assert.equal(exportGroups.length, 1, 'the expanded toggle controls the format group')
  const exportItems = buttons(exportGroups[0])
  assert.equal(
    buttons(tree).some(item => item.props?.role === 'menuitem'),
    false,
    'the export disclosure does not claim to be a menu',
  )
  assert.deepEqual(
    exportItems.map(item => textOf(item).trim()),
    ['exportMd', 'exportJson', 'exportSrt', 'exportTxt'],
    'the export group offers Markdown, JSON, SRT and plain text',
  )
  const anchorCount = anchors.length
  exportItems[0].props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  const exportCall = fetchHeaders.find(call => call.path.startsWith('/meetings/export?'))
  assert.ok(exportCall, 'the export goes to the engine')
  assert.equal(exportCall.path, '/meetings/export?id=20261210-130000&format=md')
  assert.equal(exportCall.authorization, 'Bearer render-token', 'the token rides in the header, never the URL')
  assert.equal(anchors.length, anchorCount + 1, 'the download is handed to an anchor')
  assert.equal(anchors.at(-1).download, 'weekly.md', 'the file takes the Content-Disposition name')
  tree = render()
  assert.equal(
    buttons(tree).some(item => textOf(item).trim() === 'exportMd'),
    false,
    'the export disclosure closes after a choice',
  )

  // Metadata editor: it opens directly under the row being edited and is
  // scrolled into view, so clicking Edit on a low row changes something visible.
  const editorScrolls = []
  const editorNode = { scrollIntoView: options => editorScrolls.push(options) }
  documentIds.set('dshm-info-editor', editorNode)
  click(tree, 'editInfo')
  tree = render()
  await settleAll()
  // The row and its editor are siblings in one fragment: nothing sits between them.
  const rowFragment = []
  walk(tree, node => {
    if (node.type === 'Fragment' && (node.children ?? []).some(child => child?.props?.id === 'dshm-info-editor'))
      rowFragment.push(node)
  })
  assert.equal(rowFragment.length, 1, 'the editor is rendered')
  assert.equal(rowFragment[0].children.length, 2, 'the fragment holds exactly the row and its editor')
  assert.ok(
    buttons(rowFragment[0].children[0]).some(item => item.props?.key === `edit-${originalId}`),
    'the editor follows its library row',
  )
  assert.equal(
    rowFragment[0].children[1].props.id,
    'dshm-info-editor',
    'nothing renders between the row and its editor',
  )
  assert.deepEqual(
    editorScrolls.map(options => options.block),
    ['nearest'],
    'opening the editor scrolls it into view',
  )
  const titleInput = controls(tree, node => node.props?.placeholder === 'infoTitlePlaceholder')[0]
  const projectInput = controls(tree, node => node.props?.placeholder === 'infoProjectPlaceholder')[0]
  const tagInput = controls(tree, node => node.type === 'input' && node.props?.['aria-label'] === 'infoTags')[0]
  const notesField = controls(
    tree,
    node => node.type === 'textarea' && node.props?.placeholder === 'infoNotesPlaceholder',
  )[0]
  assert.ok(
    titleInput && projectInput && tagInput && notesField,
    'the editor has title, project, tags and notes fields',
  )
  assert.ok(textOf(tree).includes('#q3'), 'existing tags open as chips')
  change(titleInput, 'Week 50 sync')
  change(projectInput, 'Roadmap 2027')
  change(tagInput, 'launch')
  tagInput.props.onKeyDown({ key: 'Enter', preventDefault() {} })
  change(notesField, 'Decisions and owners.')
  tree = render()
  assert.ok(textOf(tree).includes('launch'), 'Enter turns the tag draft into a chip')
  click(tree, 'save')
  await new Promise(resolve => setTimeout(resolve, 30))
  const infoRequest = fetchBodies.filter(call => call.path === '/meetings/info').at(-1)
  assert.ok(infoRequest, 'saving patches the meeting info')
  assert.deepEqual(JSON.parse(infoRequest.body), {
    id: originalId,
    title: 'Week 50 sync',
    project: 'Roadmap 2027',
    tags: ['q3', 'vad', 'launch'],
    notes: 'Decisions and owners.',
  })
  assert.ok(fetchCalls.includes('PATCH /meetings/info'), 'metadata is written with PATCH /meetings/info')
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('Week 50 sync'), 'the list shows the saved title')
  assert.ok(textOf(tree).includes('saved'), 'the save is confirmed on the notice board')
  assert.equal(
    controls(tree, node => node.props?.placeholder === 'infoTitlePlaceholder').length,
    0,
    'the editor closes after saving',
  )

  // The settings dialog opens on the general page: the engine block, minutes
  // (with the model select from the DSH catalogue) and translation targets —
  // and nothing else until "more" is asked for.
  click(tree, 'settings')
  tree = render()
  const generalText = textOf(tree)
  assert.ok(generalText.includes('tabGeneral'), 'settings open on the general page')
  assert.ok(
    generalText.includes('engineSection') &&
      generalText.includes('minutesSection') &&
      generalText.includes('translateSection'),
    'the general page holds the engine, minutes and translation targets',
  )
  assert.ok(generalText.includes('minutesModel'), 'the minutes model is chosen on the general page')
  assert.ok(
    !generalText.includes('refineSection') && !generalText.includes('advancedGroup'),
    'refinement and advanced items are not on the general page',
  )
  const openLabels = buttons(tree).map(item => textOf(item).trim())
  assert.ok(
    ['tabGeneral', 'tabMinutes', 'tabTranslate', 'tabSpeakers', 'tabAudio'].every(label => openLabels.includes(label)),
    'every settings page is a tab of the open dialog, nothing hidden behind an advanced gate',
  )
  assert.ok(!openLabels.includes('advancedSettings'), 'there is no separate advanced settings entrance')
  assert.ok(
    !['tabModels', 'tabAi', 'tabOverlay', 'tabRecognitionAdvanced'].some(label => openLabels.includes(label)),
    'models, AI correction, the overlay and expert recognition have no entrance',
  )
  click(tree, 'tabMinutes')
  tree = render()
  assert.ok(textOf(tree).includes('minutesLanguage'), 'the advanced minutes page holds its language and effort')
  click(tree, 'tabGeneral')
  tree = render()
  assert.ok(textOf(tree).includes('meetingLanguage'), 'the meeting language lives on the general page')

  // Recording sources sit on the general page, where they are easiest to reach:
  // the microphone can be switched off for system-audio-only (internal) recording,
  // and the last source on cannot be switched off.
  assert.ok(textOf(tree).includes('remoteMeetingLabel'), 'the system audio switch is on the general page')
  // Recording sources: the microphone can be switched off for system-audio-only
  // (internal) recording, and the last source on cannot be switched off.
  assert.ok(
    textOf(tree).includes('sourceGroup') && textOf(tree).includes('micSourceLabel'),
    'the general page starts with its recording sources',
  )
  assert.ok(
    textOf(tree).includes('micSourceHint') && textOf(tree).includes('sourceAtLeastOne'),
    'the switches explain what off means',
  )
  const sourceSwitch = key => {
    const found = []
    walk(tree, node => {
      if (node.type === 'label' && textOf(node).includes(key))
        walk(node, child => {
          if (child.type === 'input' && child.props?.type === 'checkbox') found.push(child)
        })
    })
    return found[0]
  }
  assert.equal(sourceSwitch('micSourceLabel').props.checked, true, 'the microphone is on by default')
  sourceSwitch('remoteMeetingLabel').props.onChange({ target: { checked: true } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.equal(settingsPayload.remoteMeeting, true, 'the system audio switch saves its setting')
  sourceSwitch('micSourceLabel').props.onChange({ target: { checked: false } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.equal(settingsPayload.micEnabled, false, 'the microphone can be switched off for internal recording only')
  assert.equal(sourceSwitch('micSourceLabel').props.checked, false, 'the switch reflects the saved value')
  // With the microphone already off, switching system audio off would leave no
  // source; that change is refused and nothing is saved.
  const savesBefore = fetchBodies.filter(call => call.path === '/settings' && call.body).length
  sourceSwitch('remoteMeetingLabel').props.onChange({ target: { checked: false } })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(settingsPayload.remoteMeeting, true, 'the last recording source stays on')
  assert.equal(
    fetchBodies.filter(call => call.path === '/settings' && call.body).length,
    savesBefore,
    'no save is attempted for it',
  )
  sourceSwitch('micSourceLabel').props.onChange({ target: { checked: true } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  sourceSwitch('remoteMeetingLabel').props.onChange({ target: { checked: false } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.equal(settingsPayload.micEnabled, true, 'the microphone can be switched back on')
  assert.equal(settingsPayload.remoteMeeting, false, 'the system audio switch can be switched back off')
  await settle()
  tree = render()
  // The page behind the modal is inert while the dialog is open.
  let contentWrapper = null
  walk(tree, node => {
    if (node.type === 'div' && node.props?.inert !== undefined && !node.props?.role) contentWrapper = node
  })
  assert.ok(contentWrapper, 'the page content is marked inert behind the modal')
  // Number fields (the speakers page has them) are named after their row and
  // commit on blur, so clearing one does not snap to the minimum.
  click(tree, 'tabSpeakers')
  tree = render()
  const speakerNumber = controls(tree, node => node.type === 'input' && node.props?.type === 'number')[0]
  assert.ok(
    speakerNumber && typeof speakerNumber.props['aria-label'] === 'string' && speakerNumber.props['aria-label'],
    'a number field is named after its row',
  )
  assert.equal(speakerNumber.props.onChange, undefined, 'a number field does not save per keystroke')
  assert.equal(typeof speakerNumber.props.onBlur, 'function', 'a number field commits on blur')
  click(tree, 'tabGeneral')
  tree = render()
  // A refused save is reported and the control rolls back to what the engine holds.
  const autoMinutesToggle = []
  walk(tree, node => {
    if (node.type === 'label' && textOf(node).includes('autoMinutes'))
      walk(node, child => {
        if (child.type === 'input' && child.props?.type === 'checkbox') autoMinutesToggle.push(child)
      })
  })
  assert.ok(autoMinutesToggle[0], 'the automatic-minutes toggle is on the general page')
  const labelledToggle = (tree2, key) => {
    let found = null
    walk(tree2, node => {
      if (node.type === 'label' && textOf(node).includes(key))
        walk(node, child => {
          if (child.type === 'input' && child.props?.type === 'checkbox') found = child
        })
    })
    return found
  }
  const translateToggle = labelledToggle(tree, 'translateEnabled')
  assert.ok(
    translateToggle && translateToggle.props.checked,
    'the general settings translation switch reflects the saved targets',
  )
  translateToggle.props.onChange({ target: { checked: false } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.deepEqual(settingsPayload.translateTo, [], 'turning the settings switch off disables translation targets')
  assert.equal(labelledToggle(tree, 'translateEnabled').props.checked, false)
  labelledToggle(tree, 'translateEnabled').props.onChange({ target: { checked: true } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.ok(settingsPayload.translateTo.length > 0, 'turning it on selects a usable target again')
  assert.equal(labelledToggle(tree, 'translateEnabled').props.checked, true)
  settingsFailNext = true
  autoMinutesToggle[0].props.onChange({ target: { checked: true } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('settingsSaveFailed'), 'a refused settings save is reported on the notice board')
  // The raw engine answer is the tooltip on a notice's text.
  const noticeTitle = key => {
    let title
    walk(tree, node => {
      if (node.type === 'span' && node.props?.key === key)
        walk(node, child => {
          if (child !== node && child.type === 'span' && child.props?.title !== undefined) title = child.props.title
        })
    })
    return title
  }
  assert.equal(
    noticeTitle('settingsNotice'),
    'bad-setting',
    'the raw engine answer stays available as the notice tooltip',
  )
  const autoMinutesAfter = []
  walk(tree, node => {
    if (node.type === 'label' && textOf(node).includes('autoMinutes'))
      walk(node, child => {
        if (child.type === 'input' && child.props?.type === 'checkbox') autoMinutesAfter.push(child)
      })
  })
  assert.equal(autoMinutesAfter[0].props.checked, false, 'the refused value rolls back to what the engine holds')
  const settingsRecognition = tree =>
    controls(tree, node => node.type === 'select' && node.props?.id === 'dshm-asr-model-picker')[0]
  const recognitionOptions = tree => {
    const values = []
    walk(settingsRecognition(tree), node => {
      if (node.type === 'option') values.push(node.props.value)
    })
    return values
  }
  assert.equal(settingsRecognition(tree).props.value, 'local:sensevoice', 'the configured local model is selected')
  assert.ok(
    recognitionOptions(tree).includes('remote:qwen3-asr'),
    'Settings offers the discovered remote models in the same picker as the quick bar',
  )
  assert.ok(recognitionOptions(tree).includes('remote:'), 'Settings can pick automatic remote model discovery')
  assert.equal(
    controls(tree, node => node.props?.type === 'radio' && node.props?.name === 'asrEngine').length,
    0,
    'the old engine radios are gone',
  )
  const generalNow = textOf(tree)
  assert.ok(generalNow.includes('engineLocal') && generalNow.includes('engineHttp'), 'each engine is named')
  assert.ok(generalNow.includes('recognitionStatus'), 'the engine-reported status is shown in the dialog')
  assert.equal(
    controls(tree, node => node.props?.placeholder === 'engineModelPlaceholder').length,
    1,
    'remote API address and model name can be configured even while the local engine is selected',
  )

  // Closing with a field still focused must not lose its last edit: Escape blurs
  // the focused control first (which flushes its save), then closes and puts
  // focus back on the Settings button.
  let dialog = null
  walk(tree, node => {
    if (node.props?.role === 'dialog' && node.props?.['aria-modal'] === 'true') dialog = node
  })
  assert.ok(dialog, 'the settings dialog is a modal dialog')
  const folderNow = controls(tree, node => node.props?.placeholder === 'minutesDirPlaceholder')[0]
  assert.ok(folderNow, 'the minutes folder field is on the general page')
  let blurred = 0
  let focused = 0
  globalThis.document.activeElement = {
    blur: () => {
      blurred += 1
      folderNow.props.onBlur({ target: { value: '/Users/me/Typed, then Escape' } })
    },
  }
  const settingsButton = buttons(tree).find(item => textOf(item).trim() === 'settings')
  settingsButton.props.ref.current = {
    focus: () => {
      focused += 1
    },
  }
  dialog.props.onKeyDown({ key: 'Escape' })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.equal(blurred, 1, 'the focused field is blurred before the dialog unmounts')
  assert.equal(settingsPayload.minutesDir, '/Users/me/Typed, then Escape', 'its pending save was flushed by that blur')
  assert.equal(
    buttons(tree).some(item => item.props?.role === 'dialog'),
    false,
    'the dialog is gone',
  )
  assert.equal(controls(tree, node => node.props?.role === 'dialog').length, 0, 'no dialog remains in the tree')
  assert.equal(focused, 1, 'focus returns to the Settings button')
  globalThis.document.activeElement = null
  settingsButton.props.ref.current = null
  let inertAfter = []
  walk(tree, node => {
    if (node.type === 'div' && node.props?.inert !== undefined) inertAfter.push(node)
  })
  assert.equal(inertAfter.length, 0, 'the page content is interactive again once the dialog is closed')

  // A running re-cut blocks Start and names itself in the status line; a
  // refused start shows the engine's code in words, and an unknown code as detail.
  engineState.recutting = true
  tree = render()
  await settle()
  tree = render()
  const recordBusy = buttons(tree).find(item => textOf(item).trim().startsWith('start'))
  assert.equal(recordBusy.props.title, 'reasonRecutting', 'a running re-cut blocks Start with its reason')
  assert.ok(textOf(tree).includes('reasonRecutting'), 'the status line names the running job instead of idle')
  engineState.recutting = false
  tree = render()
  await settle()
  tree = render()
  startAnswer = 'recutting'
  click(tree, 'start')
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.ok(
    textOf(tree).includes('startFailed') && textOf(tree).includes('reasonRecutting'),
    'a refused start is explained with the known code in words',
  )
  startAnswer = 'engine-restarted-twice'
  click(tree, 'start')
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.equal(
    noticeTitle('startNotice'),
    'engine-restarted-twice',
    'the raw code stays available as the notice tooltip',
  )

  // The missing-model banner offers the way out: its button opens Settings on the Models tab.
  engineState.recognition = { engine: 'sensevoice', ready: false, reason: 'no-model', baseUrl: '', model: '' }
  tree = render()
  await settle()
  tree = render()
  const downloadsBefore = fetchBodies.filter(call => call.path === '/models/download').length
  click(tree, 'downloadMissing')
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(
    fetchBodies.filter(call => call.path === '/models/download').length,
    downloadsBefore + 1,
    'the banner downloads what is missing without a settings detour',
  )
  assert.ok(
    JSON.parse(fetchBodies.filter(call => call.path === '/models/download').at(-1).body).core === true,
    'the core piece is asked for',
  )
  engineState.recognition = { engine: 'sensevoice', ready: true, reason: null, baseUrl: '', model: '' }
  click(tree, 'settings')
  tree = render()
  await settle()
  tree = render()
  click(tree, 'tabGeneral')
  tree = render()
  await settle()
  tree = render()

  // The meeting library folder is chosen next to the exported minutes folder.
  const dataDirField = controls(tree, node => node.props?.placeholder === 'meetingsDirPlaceholder')[0]
  assert.ok(dataDirField, 'the meeting data folder field is on the general page')
  dataDirField.props.onBlur({ target: { value: '/Users/me/Vault/会议数据' } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.equal(settingsPayload.meetingsDir, '/Users/me/Vault/会议数据', 'the meeting data folder is saved on blur')

  // Picking a remote model in Settings sets its engine and model together.
  settingsRecognition(tree).props.onChange({ target: { value: 'remote:qwen3-asr' } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.equal(settingsPayload.asrEngine, 'openai-http', 'choosing a remote model switches to the compatible service')
  assert.equal(settingsPayload.asrModel, 'qwen3-asr', 'the chosen model is saved')
  assert.equal(settingsRecognition(tree).props.value, 'remote:qwen3-asr', 'the saved remote model remains selected')
  const urlField = controls(tree, node => node.props?.['aria-label'] === 'engineBaseUrl')[0]
  const modelField = controls(tree, node => node.props?.placeholder === 'engineModelPlaceholder')[0]
  const timeoutField = controls(
    tree,
    node => node.props?.type === 'number' && node.props?.min === 5 && node.props?.max === 600,
  )[0]
  assert.ok(urlField && modelField && timeoutField, 'the HTTP engine shows URL, model and timeout fields')
  urlField.props.onBlur({ target: { value: 'http://127.0.0.1:9000' } })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(settingsPayload.asrBaseUrl, 'http://127.0.0.1:9000', 'the URL is saved on blur')
  // A successful probe names the model it would pick and lists what the server offered.
  click(tree, 'testConnection')
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  const probeRequest = fetchBodies.filter(call => call.path === '/recognition/test').at(-1)
  assert.ok(probeRequest, 'the test button posts a probe')
  assert.equal(JSON.parse(probeRequest.body).baseUrl, 'http://127.0.0.1:9000', 'the probe uses the address on screen')
  const probeText = textOf(tree)
  assert.ok(probeText.includes('testOk'), 'a successful probe reports the round trip')
  const modelChips = []
  walk(tree, node => {
    if (node.type === 'span' && node.props?.['data-picked'] === 'true') modelChips.push(node)
  })
  assert.deepEqual(
    modelChips.map(node => textOf(node).trim()),
    ['qwen3-asr'],
    'the model that would be picked is marked among the discovered ones',
  )
  assert.ok(probeText.includes('testModels') && probeText.includes('qwen3'), 'the discovered models are listed')
  // A failed probe is a message, not a thrown error; a model-less server says so too.
  recognitionAnswer = { ok: false, error: 'fetch failed: ECONNREFUSED', ms: 3 }
  click(tree, 'testConnection')
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.ok(
    textOf(tree).includes('testFailed') && textOf(tree).includes('ECONNREFUSED'),
    'a failed probe explains itself',
  )
  recognitionAnswer = { ok: true, models: [], picked: null, ms: 5 }
  click(tree, 'testConnection')
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.ok(textOf(tree).includes('testOkNoPick'), 'a server without a speech model says so')
  recognitionAnswer = { ok: true, models: [{ id: 'qwen3-asr', model_type: 'audio_stt' }], picked: 'qwen3-asr', ms: 1 }
  // The masthead status line follows /state: a not-ready engine names its reason
  // and, for a missing VAD under the HTTP engine, the banner asks for the small download.
  engineState.recognition = {
    engine: 'openai-http',
    ready: false,
    reason: 'no-vad',
    baseUrl: 'http://127.0.0.1:9000',
    model: '',
  }
  tree = render()
  await settle()
  tree = render()
  const notReadyText = textOf(tree)
  assert.ok(notReadyText.includes('reasonNoVadModel'), 'the status line names why recognition is not ready')
  assert.ok(
    notReadyText.includes('missingVad') && notReadyText.includes('missingVadHint'),
    'the banner asks for the VAD download under the HTTP engine',
  )
  assert.equal(
    notReadyText.includes('missingCoreHint'),
    false,
    'the banner does not promise the 232 MB model under the HTTP engine',
  )
  assert.ok(notReadyText.includes('engineBadgeHttp'), 'the engine chip names the OpenAI-compatible engine')
  const recordButton = buttons(tree).find(item => textOf(item).trim().startsWith('start'))
  assert.equal(recordButton.props['aria-disabled'], 'true', 'start is blocked while recognition is not ready')
  assert.equal(recordButton.props.title, 'reasonNoVadModel', 'the blocked start button explains itself')
  engineState.recognition = { engine: 'sensevoice', ready: true, reason: null, baseUrl: '', model: '' }
  tree = render()
  await settle()
  tree = render()

  // The models tab keeps the three local downloads; under the HTTP engine it
  // says that the core download is only the small voice activity model, and the
  click(tree, 'tabTranslate')
  tree = render()
  await settle()
  tree = render()
  const settingsText = textOf(tree)
  assert.ok(settingsText.includes('translateEnabled'), 'the translation tab exposes its switch')
  assert.ok(settingsText.includes('translateToggleHint'), 'the tab explains that translation is opt-in')
  assert.ok(settingsText.includes('retranslateModel'), 'the retranslate model is selectable')
  assert.ok(settingsText.includes('retranslateEffort'), 'the retranslate effort is selectable')
  assert.ok(settingsText.includes('retranslateBudget'), 'the retranslate budget is editable')
  assert.ok(settingsText.includes('retranslateHint'), 'the page explains that a new language is not backfilled')

  // A running job shows progress and a cancel button.
  engineState.retranslate = { ...engineState.retranslate, active: true, done: 1, total: 3 }
  tree = render()
  await settle()
  tree = render()
  const busyText = textOf(tree)
  assert.ok(busyText.includes('retranslateRunning'), 'progress is shown while the job runs')
  click(tree, 'retranslateCancel')

  // Back to the transcript: the meeting actions live in the second row.
  click(tree, 'transcript')
  tree = render()
  await settle()
  tree = render()

  // Starting a retranslation posts to the engine with the current targets.
  engineState.retranslate = { ...engineState.retranslate, active: false, dir: 'other-meeting' }
  tree = render()
  await settle()
  tree = render()
  click(tree, 'retranslate')
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.ok(
    fetchCalls.some(call => call.startsWith('POST /translate/retranslate/start')),
    `the retranslate button starts a job (${fetchCalls.slice(-5).join(', ')})`,
  )

  // The audio tab carries the capture settings: the input device, what the browser
  // may process, and the remote-meeting switch that used to sit on the models tab.
  click(tree, 'tabAudio')
  tree = render()
  await settle()
  tree = render()
  const audioText = textOf(tree)
  assert.ok(audioText.includes('micDeviceLabel'), 'the input device is selectable')
  assert.ok(audioText.includes('micProcessingLabel'), 'the microphone processing mode is selectable')
  assert.ok(audioText.includes('micProcessingClean'), 'the clean mode is offered')
  assert.ok(audioText.includes('sourcesInGeneral'), 'the audio page points to the general page for recording sources')
  assert.ok(!audioText.includes('micSourceLabel'), 'the audio page no longer repeats the source switches')
  click(tree, 'close')
  tree = render()
  assert.equal(controls(tree, node => node.props?.role === 'dialog').length, 0, 'the dialog closes')

  // Tracked captions use source-prefixed labels and source-local speaker
  // namespaces. Closing the saved meeting returns to the live captions.
  click(tree, 'backToCurrent')
  engineState.captions = [
    { id: 's0001', seq: 1, t0: 0, t1: 1, source: 'mic', speaker: 1, text: '本机说话', lang: 'zh', translations: {} },
    {
      id: 's0002',
      seq: 2,
      t0: 0.5,
      t1: 1.5,
      source: 'remote',
      speaker: 1,
      text: '远端说话',
      lang: 'zh',
      translations: {},
    },
    { id: 's0003', seq: 3, t0: 2, t1: 3, source: 'mic', speaker: 2, text: '本机第二人', lang: 'zh', translations: {} },
  ]
  engineState.diarizationRev = 2
  engineState.speakerTracks = {
    mic: { count: 2, quality: { silhouette: 0.6, lowConfidence: false }, groups: [] },
    remote: { count: 1, quality: { silhouette: 0.6, lowConfidence: false }, groups: [] },
  }
  tree = render()
  await settle()
  tree = render()
  const trackedText = textOf(tree)
  // The stub t() returns the key itself. Track-specific labels are gone; the
  // numbering itself is covered in test-client-modules with the real helper.
  assert.ok(trackedText.includes('speakerNumbered'), 'diarized speakers use the neutral speaker label')
  assert.ok(
    !trackedText.includes('micSpeaker') && !trackedText.includes('remoteSpeaker'),
    'track names do not appear in speaker labels',
  )
  engineState.speakerTracks.mic.quality = {
    lowConfidence: false,
    units: 4,
    assigned: 3,
    ambiguous: 1,
    mixed: 1,
    speakers: 2,
    requestedSpeakers: 3,
    speakerCountMatches: false,
  }
  tree = render()
  await settle()
  tree = render()
  const diagnosticText = textOf(tree)
  assert.ok(diagnosticText.includes('diarizeDetailHint'), 'unassigned/mixed caption diagnostics are shown')
  assert.ok(diagnosticText.includes('diarizeCountMismatch'), 'a requested-count mismatch is surfaced')
  click(tree, 'speakerNumbered')
  tree = render()
  let popover = null
  walk(tree, node => {
    if (node.props?.style?.zIndex === 31) popover = node
  })
  assert.ok(popover, 'clicking a speaker chip opens its menu')
  const menuLabels = buttons(popover).map(item => textOf(item).trim())
  assert.equal(
    menuLabels.filter(label => label === 'speakerNumbered').length,
    2,
    'the microphone menu lists both microphone speakers',
  )
  assert.ok(!textOf(popover).includes('remoteSpeaker'), 'the microphone menu does not mix in remote speakers')
  assert.ok(
    buttons(popover).some(item => item.props?.autoFocus === true),
    'focus moves into the popover when it opens',
  )
  // Escape closes it; a chip near the right edge of the panel is clamped inside the panel, not the window.
  popover.props.onKeyDown({ key: 'Escape', stopPropagation() {} })
  tree = render()
  assert.equal(
    buttons(tree).some(item => item.props?.key === 'rename'),
    false,
    'Escape closes the speaker popover',
  )
  const speakerChip = buttons(tree).find(item => textOf(item).trim() === 'speakerNumbered')
  speakerChip.props.onClick({
    currentTarget: {
      getBoundingClientRect: () => ({ left: 300, bottom: 200, right: 420 }),
      closest: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, right: 360, bottom: 600 }) }),
    },
    target: {},
  })
  tree = render()
  popover = null
  walk(tree, node => {
    if (node.props?.style?.zIndex === 31) popover = node
  })
  assert.ok(popover, 'the popover reopens')
  assert.equal(popover.props.style.left, 360 - 250 - 8, 'the popover is clamped to the page panel right edge')
  popover.props.onKeyDown({ key: 'Escape', stopPropagation() {} })
  tree = render()
  speakerChip.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 0, bottom: 0 }) }, target: {} })
  tree = render()
  popover = null
  walk(tree, node => {
    if (node.props?.style?.zIndex === 31) popover = node
  })
  click(popover, 'renameSpeaker')
  tree = render()
  await settle()
  let renameInput = null
  walk(tree, node => {
    if (node.type === 'input' && node.props?.placeholder === 'speakerPlaceholder') renameInput = node
  })
  assert.ok(renameInput, 'rename opens an input')
  renameInput.props.onChange({ target: { value: '本地甲' } })
  tree = render()
  await settle()
  renameInput = null
  walk(tree, node => {
    if (node.type === 'input' && node.props?.placeholder === 'speakerPlaceholder') renameInput = node
  })
  assert.equal(renameInput.props.value, '本地甲', 'the rename input follows what the user typed')
  renameInput.props.onKeyDown({ key: 'Escape' })
  tree = render()
  await settle()
  engineState.captions[0].speakerName = 'Alice'

  click(tree, 'settings')
  tree = render()
  click(tree, 'tabSpeakers')
  tree = render()
  await settle()
  tree = render()
  const speakerSettingsText = textOf(tree)
  assert.ok(speakerSettingsText.includes('micExpectedSpeakers'), 'microphone expected count has its own setting')
  assert.ok(speakerSettingsText.includes('remoteExpectedSpeakers'), 'remote expected count has its own setting')
  assert.ok(speakerSettingsText.includes('voiceprintMatchingLabel'), 'live voiceprint matching has its own switch')
  assert.ok(speakerSettingsText.includes('voiceprintSaved'), 'a speaker with a saved template shows its badge')
  const rememberVoice = buttons(tree).find(item => item.props?.key === 'rememberVoice-mic:1')
  assert.ok(rememberVoice, 'a named speaker can be enrolled manually')
  rememberVoice.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 40))
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('voiceprintRemembered'), 'saving shows feedback inside the settings dialog')
  await new Promise(resolve => setTimeout(resolve, 4200))
  tree = render()
  await settle()
  tree = render()
  assert.equal(textOf(tree).includes('voiceprintRemembered'), false, 'the inline feedback disappears after a while')
  let voiceprintToggle = null
  walk(tree, node => {
    if (node.type !== 'label' || !textOf(node).includes('voiceprintMatchingLabel')) return
    walk(node, child => {
      if (child.type === 'input' && child.props?.type === 'checkbox') voiceprintToggle = child
    })
  })
  assert.ok(voiceprintToggle, 'the live voiceprint matching checkbox is rendered')
  voiceprintToggle.props.onChange({ target: { checked: true } })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  await settle()
  tree = render()
  assert.equal(settingsPayload.voiceprintMatching, true, 'enabling live voiceprint matching posts its setting')

  // Matching saved voiceprints is a separate button, disabled until speaker
  // separation has produced speaker labels; diarization itself posts directly.
  const captionsWithSpeakers = engineState.captions
  engineState.captions = captionsWithSpeakers.map(caption => {
    const copy = { ...caption }
    delete copy.speaker
    delete copy.speakerName
    return copy
  })
  tree = render()
  await settle()
  tree = render()
  let matchButton = buttons(tree).find(item => item.props?.key === 'matchVoiceprints')
  assert.ok(matchButton, 'the voiceprint matching button is rendered')
  assert.equal(matchButton.props['aria-disabled'], 'true', 'matching waits for speaker separation')
  assert.equal(matchButton.props.title, 'reasonNeedSpeakers', 'the disabled reason points to separation first')
  engineState.captions = captionsWithSpeakers
  tree = render()
  await settle()
  tree = render()
  matchButton = buttons(tree).find(item => item.props?.key === 'matchVoiceprints')
  assert.equal(matchButton.props['aria-disabled'], undefined, 'matching activates once speakers are separated')
  const beforeMatchCalls = fetchCalls.filter(call => call === 'POST /voiceprints/match').length
  matchButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  await settle()
  assert.equal(
    fetchCalls.filter(call => call === 'POST /voiceprints/match').length,
    beforeMatchCalls + 1,
    'the separate button posts a voiceprint match request',
  )
  tree = render()
  await settle()
  tree = render()
  const diarizeButton = buttons(tree).find(item => item.props?.key === 'diarize')
  const beforeDiarizeCalls = fetchCalls.filter(call => call === 'POST /diarize').length
  diarizeButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  await settle()
  assert.equal(
    fetchCalls.filter(call => call === 'POST /diarize').length,
    beforeDiarizeCalls + 1,
    'the diarization button posts immediately without a dialog',
  )
  const diarizeRequest = fetchBodies.filter(item => item.path === '/diarize').at(-1)
  assert.equal('matchVoiceprints' in JSON.parse(diarizeRequest.body), false)
  tree = render()
  await settle()
  tree = render()

  // A long clustering pass names its stage and offers an immediate cancel.
  engineState.diarizing = true
  engineState.diarizeDir = engineState.dir
  engineState.diarizeProgress = { done: 947, total: 1000, stage: 'clustering' }
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('diarizingStage'), 'the progress notice names the active stage')
  const cancelDiarize = buttons(tree).find(item => item.props?.key === 'cancelDiarize')
  assert.ok(cancelDiarize, 'the progress notice offers cancel')
  const beforeCancel = fetchCalls.filter(call => call === 'POST /diarize/cancel').length
  cancelDiarize.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  await settle()
  assert.equal(
    fetchCalls.filter(call => call === 'POST /diarize/cancel').length,
    beforeCancel + 1,
    'the cancel action posts the cancel request',
  )
  engineState.diarizing = false
  engineState.diarizeDir = null
  engineState.diarizeProgress = null
  tree = render()
  await settle()
  tree = render()
  engineState.speakerQuality = { failed: true, timedOut: true }
  tree = render()
  await settle()
  tree = render()
  assert.ok(textOf(tree).includes('diarizeTimedOut'), 'an idle-timeout stop is explained in the page')
  engineState.speakerQuality = null
  tree = render()
  await settle()
  tree = render()

  // The re-cut button is gone from the bar (see above); its engine route and the
  // AI-correction carry it reports stay covered by the engine-side tests.
  assert.ok(!buttons(tree).some(item => item.props?.key === 'recut'), 'no re-cut button in the bar')

  // ── the transcript tab reads as a dialogue when the engine reports turns ──
  if (buttons(tree).some(item => textOf(item).trim() === 'close')) {
    click(tree, 'close')
    tree = render()
    await settle()
    tree = render()
  }
  const dialogueOriginalCaptions = engineState.captions
  engineState.turns = [
    {
      id: 't0001',
      source: 'mic',
      speaker: null,
      name: null,
      t0: 0,
      t1: 5,
      count: 2,
      text: '大家好，今天讨论 Qwen3 的接入方案 先看第一版时间安排和负责人分工',
      captionIds: ['s0001', 's0002'],
      translations: {},
    },
    {
      id: 't0002',
      source: 'remote',
      speaker: 1,
      name: '李四',
      t0: 6,
      t1: 9,
      count: 1,
      text: '我先补充一点预算',
      captionIds: ['s0003'],
      translations: { en: 'Let me add a word on budget' },
    },
  ]
  // The captions the turns were built from: a long turn holds several recognised segments.
  engineState.captions = [
    { id: 's0001', seq: 1, t0: 0, t1: 2, text: '大家好，今天讨论 Qwen3 的接入方案', lang: 'zh', translations: {} },
    { id: 's0002', seq: 2, t0: 3, t1: 5, text: '先看第一版时间安排和负责人分工', lang: 'zh', translations: {} },
    { id: 's0003', seq: 3, t0: 6, t1: 9, text: '我先补充一点预算', lang: 'zh', translations: {} },
  ]
  tree = render()
  if (buttons(tree).some(item => textOf(item).trim() === 'backToCurrent')) {
    click(tree, 'backToCurrent')
    tree = render()
    await settle()
    tree = render()
  }
  click(tree, 'transcript')
  await settle()
  tree = render()
  const dialogue = textOf(tree)
  assert.ok(
    dialogue.includes('speakerNumbered') && dialogue.includes('李四'),
    'unseparated tracks and named speakers share the generic dialogue layout',
  )
  assert.ok(dialogue.includes('大家好，今天讨论 Qwen3 的接入方案'), 'a turn shows its text')
  const turnParagraphs = []
  walk(tree, node => {
    if (node.type === 'p') turnParagraphs.push(textOf(node))
  })
  assert.ok(
    turnParagraphs.some(text => text.includes('大家好，今天讨论 Qwen3 的接入方案')) &&
      turnParagraphs.some(text => text.includes('先看第一版时间安排和负责人分工')),
    "one speaker's long turn is shown as separate paragraphs, one per recognised segment",
  )
  assert.ok(dialogue.includes('turnCount'), 'a merged turn says how many lines it holds')
  assert.ok(dialogue.includes('Let me add a word on budget'), 'translations sit under their turn')
  const turnTimes = buttons(tree).filter(
    item => item.props?.type === 'button' && /^\d{1,2}:\d{2}$/.test(textOf(item).trim()),
  )
  assert.equal(turnTimes.length, 3, 'every turn has a time button, and each later segment its own')
  assert.ok(!dialogue.includes('First line'), 'caption rows are replaced by turns')
  // A search hit marks the text inside the turn.
  const transcriptSearch = controls(tree, node => node.props?.placeholder === 'searchPlaceholder')[0]
  change(transcriptSearch, 'qwen3')
  await settle()
  tree = render()
  const turnMarks = []
  walk(tree, node => {
    if (node.type === 'mark') turnMarks.push(textOf(node))
  })
  assert.deepEqual(turnMarks, ['Qwen3'], 'the hit inside a turn is marked, case-insensitively')
  change(transcriptSearch, '')
  await settle()
  // Every diarized speaker is numbered as one person within the meeting.
  engineState.captions = []
  engineState.turns = [
    {
      id: 't0001',
      source: 'mic',
      speaker: 1,
      name: null,
      t0: 0,
      t1: 2,
      count: 1,
      text: '我说一句',
      captionIds: ['s0001'],
      translations: {},
    },
    {
      id: 't0002',
      source: 'remote',
      speaker: 1,
      name: null,
      t0: 3,
      t1: 5,
      count: 1,
      text: '远端甲',
      captionIds: ['s0002'],
      translations: {},
    },
    {
      id: 't0003',
      source: 'remote',
      speaker: 2,
      name: null,
      t0: 6,
      t1: 8,
      count: 1,
      text: '远端乙',
      captionIds: ['s0003'],
      translations: {},
    },
  ]
  tree = render()
  const numberedText = textOf(tree)
  assert.ok(numberedText.includes('speakerNumbered'), 'all separated speakers use the neutral label')
  assert.ok(
    !numberedText.includes('speakerMe') && !numberedText.includes('speakerRemoteNumbered'),
    'no track-specific labels are rendered',
  )
  // Without turns (an older engine) the caption rows come back.
  engineState.captions = dialogueOriginalCaptions
  engineState.turns = undefined
  tree = render()
  const fallbackText = textOf(tree)
  assert.ok(
    !fallbackText.includes('speakerMe') && /▶ \d{1,2}:\d{2}/.test(fallbackText),
    'an engine without turns falls back to caption rows',
  )
  let fallbackTarget
  walk(tree, node => {
    if (node.props?.['data-transcript-play']) fallbackTarget = node
  })
  assert.ok(fallbackTarget && fallbackTarget.props.role === 'button', 'caption-row transcript text is a play target')
  const clickableCaptionText = []
  walk(tree, node => {
    if (typeof node.props?.onClick === 'function' && textOf(node).includes(textOf(fallbackTarget).slice(0, 8)))
      clickableCaptionText.push(node)
  })
  assert.ok(clickableCaptionText.length > 0, 'clicking caption-row transcript text starts playback')
  click(tree, 'library')
  tree = render()
  await settle()
  tree = render()
  if (buttons(tree).some(item => textOf(item).trim() === 'libraryReset')) {
    click(tree, 'libraryReset')
    tree = render()
    await settle()
    tree = render()
  }
  click(tree, '分栏测试')
  tree = render()
  await settle()
  tree = render()
  assert.ok(
    textOf(tree).includes('分栏测试') && textOf(tree).includes('viewingHistory'),
    'the meeting opened from the library',
  )
  let resizePanel
  globalThis.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback
    }
    observe() {
      resizePanel = width => this.callback([{ contentRect: { width } }])
      resizePanel(1000)
    }
    disconnect() {}
  }
  // The stub keeps refs in props; hand the root to the observer the way a DOM would.
  // The stub keeps refs in props; hand the root to the observer the way a DOM would,
  // then run every effect again so the width effect sees it.
  tree.props.ref.current = {}
  tree = render()
  await settleAll()
  tree = render()
  const separator = () => {
    let handle
    walk(render(), node => {
      if (node.props?.role === 'separator' && node.props?.['aria-orientation'] === 'vertical') handle = node.props
    })
    return handle
  }
  const moveColumn = key => separator().onKeyDown({ key, preventDefault() {}, stopPropagation() {} })
  assert.equal(separator()['aria-valuenow'], 50)
  moveColumn('ArrowRight')
  assert.equal(separator()['aria-valuenow'], 52)
  moveColumn('Home')
  assert.equal(separator()['aria-valuenow'], separator()['aria-valuemin'])
  const handle = {
    parentElement: { getBoundingClientRect: () => ({ left: 20, width: 1000 }) },
    hasPointerCapture: id => id === 3,
  }
  separator().onPointerMove({ currentTarget: handle, pointerId: 3, clientX: 619 })
  assert.equal(separator()['aria-valuenow'], 60)
  resizePanel(760)
  assert.ok(separator()['aria-valuenow'] < 55, 'protect both columns when the window shrinks')
  resizePanel(1000)
  assert.equal(separator()['aria-valuenow'], 60, 'restore preferred ratio when there is room')
  separator().onDoubleClick()
  assert.equal(separator()['aria-valuenow'], 50)
  assert.equal(buttons(tree).filter(item => textOf(item).trim() === 'copyTranscript').length, 1)
  const wideText = textOf(tree)
  assert.ok(
    wideText.includes('tabMeeting') && !wideText.includes('tabMinutes'),
    'a wide panel merges transcript and minutes into one 会议 tab',
  )
  assert.ok(wideText.includes('wordCount'), 'the record column has a header with the word count')
  assert.ok(
    buttons(tree).some(item => item.props?.['aria-label'] === 'play'),
    'the record column has a player bar',
  )
  assert.ok(
    wideText.includes('sectionOverview') && wideText.includes('sectionChapters') && wideText.includes('sectionMetrics'),
    'the minutes column offers its sections as tabs',
  )
  assert.ok(!wideText.includes('sectionQa'), 'a section the minutes lack has no tab')
  assert.ok(
    wideText.includes('一句话总结') && !wideText.includes('开场白'),
    'the overview section is shown first, alone',
  )
  click(tree, 'minutesPendingNextShort')
  assert.deepEqual(activeNote(), ['〔待核实：单位〕'], 'navigation reveals a table cell outside the overview')
  click(render(), 'minutesPendingPrevShort')
  assert.deepEqual(activeNote(), ['〔Needs review: Date〕'], 'previous wraps to the last annotation')
  click(render(), 'minutesPendingNextShort')
  assert.deepEqual(activeNote(), ['〔待核实：单位〕'], 'next wraps back to the first annotation')
  tree = render()
  click(tree, 'sectionChapters')
  tree = render()
  assert.ok(textOf(tree).includes('minutesPendingTotal'), 'changing sections clears the previous position')
  assert.deepEqual(activeNote(), [])
  assert.ok(
    textOf(tree).includes('开场白') && !textOf(tree).includes('一句话总结'),
    'choosing a section shows that section alone',
  )
  click(tree, 'sectionAll')
  tree = render()
  assert.ok(
    textOf(tree).includes('开场白') && textOf(tree).includes('一句话总结') && textOf(tree).includes('待定'),
    '全部 shows the whole document',
  )
  // Play: the first clip is requested; when it ends the next one follows.
  const playButton = buttons(tree).find(item => item.props?.['aria-label'] === 'play')
  playButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.ok(
    buttons(tree).some(item => item.props?.['aria-label'] === 'pause'),
    'the player is running',
  )
  assert.equal(audioContexts.length, 1, 'playback uses a fresh audio context')
  assert.ok(
    fetchCalls.some(call => call.includes('/clip?t0=0&t1=30&exact=1')),
    'playback requests a bounded exact window',
  )
  assert.ok(
    buttons(tree).some(item => String(item.props?.title ?? '').startsWith('stopClip')),
    'the active sentence follows playback',
  )
  const speedSelect = controls(tree, node => node.type === 'select' && node.props?.['aria-label'] === 'playSpeed')[0]
  const speedOptions = []
  walk(speedSelect, node => {
    if (node.type === 'option') speedOptions.push(Number(node.props.value))
  })
  assert.deepEqual(speedOptions, [1, 1.25, 1.5, 1.75, 2], 'five playback speeds are directly selectable')
  assert.equal(Number(speedSelect.props.value), 1)
  speedSelect.props.onChange({ target: { value: '1.75' } })
  tree = render()
  assert.equal(audioContexts.at(-1).nodes.at(-1).playbackRate.value, 1.75, 'changing speed updates a live clip')
  controls(tree, node => node.type === 'select' && node.props?.['aria-label'] === 'playSpeed')[0].props.onChange({
    target: { value: '1' },
  })
  tree = render()
  assert.equal(audioContexts.at(-1).nodes.at(-1).playbackRate.value, 1, 'return to normal speed')
  buttons(tree)
    .find(item => item.props?.['aria-label'] === 'pause')
    .props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.ok(
    buttons(tree).some(item => item.props?.['aria-label'] === 'play'),
    'the player pauses without discarding the position',
  )
  const rangeOf = () => controls(render(), node => node.props?.type === 'range')[0]
  assert.equal(Number(rangeOf().props.max), 9, 'the seek bar spans the recording duration')
  assert.equal(rangeOf().props.step, 0.1, 'the seek bar allows subsecond positioning')
  const clipCount = () => fetchCalls.filter(call => call.includes('/clip?')).length
  const pausedClips = clipCount()
  rangeOf().props.onChange({ target: { value: '4.5' } })
  assert.ok(
    playingLines(render()).some(line => line.includes('Second line')),
    'paused scrubbing previews the matching sentence',
  )
  assert.equal(
    buttons(render()).some(item => item.props?.['aria-label'] === 'pause'),
    false,
    'preview does not start audio',
  )
  followPlayback()
  assert.ok(
    playbackScrolls.some(item => item.id === 's0002'),
    'paused scrubbing scrolls the transcript to the sentence',
  )
  rangeOf().props.onPointerUp()
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(clipCount(), pausedClips, 'a paused seek fetches no audio before Play')
  tree = render()
  buttons(tree)
    .find(item => item.props?.['aria-label'] === 'play')
    .props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.ok(
    fetchCalls.some(call => call.includes('/clip?t0=4.5&t1=34.5&exact=1')),
    'Play resumes from the dragged cursor',
  )
  assert.ok(
    playingLines(render()).some(line => line.includes('Second line')),
    'the sentence stays highlighted after resuming',
  )
  const playingContext = audioContexts.at(-1)
  const beforeDrag = clipCount()
  rangeOf().props.onChange({ target: { value: '7.5' } })
  assert.ok(
    playingLines(render()).some(line => line.includes('Third line')),
    'dragging while playing previews the target sentence',
  )
  followPlayback()
  assert.ok(
    playbackScrolls.some(item => item.id === 's0003'),
    'dragging while playing scrolls to the target sentence',
  )
  assert.equal(clipCount(), beforeDrag, 'dragging does not restart audio until release')
  rangeOf().props.onPointerUp()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.ok(
    fetchCalls.some(call => call.includes('/clip?t0=7.5&t1=37.5&exact=1')),
    'releasing the drag continues playback from that time',
  )
  assert.equal(playingContext.closed, 1, 'the old audio is stopped when playback jumps')
  assert.equal(Number(rangeOf().props.value), 7.5, 'the time readout follows the committed seek')
  buttons(tree)
    .find(item => item.props?.['aria-label'] === 'pause')
    .props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  // Clicking the transcript word itself plays that caption, not only its timestamp button.
  const transcriptWord = (current, word) => {
    let found
    walk(current, node => {
      if (node.props?.['data-transcript-play'] && textOf(node).includes(word)) found = node
    })
    return found
  }
  const secondWord = transcriptWord(tree, 'Second line')
  assert.ok(secondWord && secondWord.props.role === 'button', 'dialogue transcript text is an accessible play target')
  assert.ok(secondWord.props.title.includes('playClip'), 'hovering the word explains that clicking plays it')
  const clipsBeforeWord = clipCount()
  const originalSelection = globalThis.window.getSelection
  globalThis.window.getSelection = () => ({ toString: () => 'Second line' })
  transcriptWord(tree, 'Second line').props.onClick({ target: { closest: () => null }, preventDefault() {} })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(clipCount(), clipsBeforeWord, 'selecting text to copy does not start playback')
  globalThis.window.getSelection = originalSelection
  secondWord.props.onClick({ target: { closest: () => null }, preventDefault() {} })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.ok(clipCount() > clipsBeforeWord, 'clicking a word starts audio')
  assert.ok(
    fetchCalls.some(call => call.includes('/clip?t0=3.5&t1=33.5&exact=1')),
    'clicking Second line starts there and requests audio beyond that caption for continuous playback',
  )
  assert.ok(
    playingLines(tree).some(line => line.includes('Second line')),
    'the clicked sentence becomes the active lyric',
  )
  // The highlight follows the audio into the next caption, not just the click point.
  audioContexts.at(-1).currentTime = 3.5
  await new Promise(resolve => setTimeout(resolve, 300))
  tree = render()
  assert.ok(
    playingLines(tree).some(line => line.includes('Third line')) &&
      !playingLines(tree).some(line => line.includes('Second line')),
    'the active lyric advances to the next caption while playback continues',
  )
  // Scrolling away pauses auto-follow and offers a clear way back.
  let transcriptScroller
  walk(tree, node => {
    if (node.type === 'div' && typeof node.props?.onScroll === 'function' && node.props?.ref) transcriptScroller = node
  })
  assert.ok(transcriptScroller, 'the transcript scroller is present during playback')
  const activeStub = documentIds.get('mtg-s0003')
  activeStub.getBoundingClientRect = () => ({ top: -200, bottom: -170 })
  const scrollHome = {
    scrollTop: 1200,
    scrollHeight: 2000,
    clientHeight: 400,
    getBoundingClientRect: () => ({ top: 0, bottom: 400, height: 400 }),
  }
  transcriptScroller.props.ref.current = scrollHome
  // Let the smooth auto-scroll grace period pass before simulating the reader's scroll.
  await new Promise(resolve => setTimeout(resolve, 950))
  const scrollsBeforeAway = playbackScrolls.length
  transcriptScroller.props.onScroll({ currentTarget: scrollHome })
  tree = render()
  const backToPlayback = buttons(tree).find(item => item.props?.['data-back-to-playback'] === 'true')
  assert.ok(
    backToPlayback && textOf(backToPlayback).includes('backToPlayback'),
    'a return-to-playback button appears after scrolling away',
  )
  followPlayback()
  assert.equal(
    playbackScrolls.length,
    scrollsBeforeAway,
    'manual scrolling is respected: playback no longer pulls the list back',
  )
  backToPlayback.props.onClick()
  tree = render()
  assert.ok(
    playbackScrolls.some(item => item.id === 's0003'),
    'the button returns to the playing sentence',
  )
  assert.ok(
    !buttons(tree).some(item => item.props?.['data-back-to-playback'] === 'true'),
    'the button disappears after returning',
  )
  transcriptWord(tree, 'Third line').props.onClick({ target: { closest: () => null }, preventDefault() {} })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.ok(
    !buttons(tree).some(item => item.props?.['aria-label'] === 'pause'),
    'clicking the playing sentence again stops it',
  )
  rangeOf().props.onChange({ target: { value: '7.5' } })
  rangeOf().props.onPointerUp()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  // A minutes citation starts playing at its caption, then the same highlight follows.
  const minutesCitation = buttons(tree).find(item => item.props?.title === 's0002')
  assert.ok(minutesCitation, 'the minutes citation exposes the referenced caption')
  const clipsBeforeCitation = clipCount()
  minutesCitation.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.ok(clipCount() > clipsBeforeCitation, 'clicking minutes text starts playback at its citation')
  assert.ok(
    playingLines(tree).some(line => line.includes('Second line')),
    'the cited caption becomes highlighted',
  )
  audioContexts.at(-1).currentTime = 3.5
  await new Promise(resolve => setTimeout(resolve, 300))
  tree = render()
  assert.ok(
    playingLines(tree).some(line => line.includes('Third line')),
    'after entering from minutes, the highlight still follows into the next caption',
  )
  transcriptWord(tree, 'Third line').props.onClick({ target: { closest: () => null }, preventDefault() {} })
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.ok(!buttons(tree).some(item => item.props?.['aria-label'] === 'pause'), 'the citation playback can be stopped')
  rangeOf().props.onChange({ target: { value: '7.5' } })
  rangeOf().props.onPointerUp()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  transcriptScroller.props.ref.current = null
  // 笔记与提问: the right column switches from the minutes to the meeting's notes
  // and AI questions; a note saves on blur, a question posts to the engine.
  click(tree, 'notes')
  tree = render()
  const notesBox = controls(tree, node => node.type === 'textarea' && node.props?.['aria-label'] === 'myNotes')[0]
  assert.ok(notesBox, 'the right column has a notes box')
  assert.equal(notesBox.props.value, '旧笔记：先记下估值', 'the notes of the meeting on screen are shown')
  const composer = controls(
    tree,
    node => node.type === 'input' && node.props?.['aria-label'] === 'noteComposerLabel',
  )[0]
  assert.ok(composer, 'a dedicated timestamped-note composer is available')
  change(composer, '记下关键数字')
  tree = render()
  click(tree, 'noteAdd')
  tree = render()
  const afterNote = controls(tree, node => node.type === 'textarea' && node.props?.['aria-label'] === 'myNotes')[0]
  assert.ok(
    afterNote.props.value.includes('旧笔记：先记下估值') && afterNote.props.value.includes('- [00:07] 记下关键数字'),
    'adding a note writes the current paused playback time at its start',
  )
  assert.ok(
    textOf(tree).includes('估值多少？') && textOf(tree).includes('10.06 亿 [s0001]'),
    'earlier questions and answers are listed',
  )
  change(notesBox, '更新后的笔记')
  notesBox.props.onBlur()
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.ok(
    fetchBodies.some(
      call =>
        call.path === '/notes' && JSON.parse(call.body).text === '更新后的笔记' && JSON.parse(call.body).id === wideId,
    ),
    'a note is saved for the viewed meeting',
  )
  const askInput = controls(tree, node => node.type === 'input' && node.props?.['aria-label'] === 'askAi')[0]
  change(askInput, '发行规模是多少')
  await settle()
  tree = render()
  click(tree, 'askSend')
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.ok(
    fetchBodies.some(
      call =>
        call.path === '/ask' &&
        JSON.parse(call.body).question === '发行规模是多少' &&
        JSON.parse(call.body).id === wideId,
    ),
    'the question is sent for the viewed meeting',
  )
  // Pasting an image uploads it into the meeting's notes-assets and inserts its Markdown.
  const previousFileReader = globalThis.FileReader
  globalThis.FileReader = class {
    readAsDataURL(file) {
      this.result = file.dataUrl
      setTimeout(() => this.onload && this.onload(), 0)
    }
  }
  let pastePrevented = false
  notesBox.props.onPaste({
    clipboardData: {
      items: [
        { type: 'image/png', getAsFile: () => ({ type: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }) },
        { type: 'text/plain', getAsFile: () => null },
      ],
    },
    preventDefault: () => {
      pastePrevented = true
    },
  })
  await new Promise(resolve => setTimeout(resolve, 80))
  tree = render()
  assert.ok(pastePrevented, 'a paste that carries an image is taken over')
  const imagePost = fetchBodies.filter(call => call.path === '/notes/image').pop()
  assert.ok(imagePost, 'the pasted image is uploaded')
  assert.deepEqual(
    {
      mime: JSON.parse(imagePost.body).mime,
      id: JSON.parse(imagePost.body).id,
      data: JSON.parse(imagePost.body).data.slice(0, 24),
    },
    { mime: 'image/png', id: wideId, data: 'data:image/png;base64,iV' },
    'the upload names the meeting and carries the image data',
  )
  const pastedBox = controls(tree, node => node.type === 'textarea' && node.props?.['aria-label'] === 'myNotes')[0]
  assert.ok(
    pastedBox.props.value.includes('- [00:07] ![图片](notes-assets/pasted-1.png)'),
    'the pasted image receives the playback time where it was added',
  )
  const imageCaptions = []
  walk(tree, node => {
    if (node.type === 'figcaption') imageCaptions.push(textOf(node))
  })
  assert.ok(
    imageCaptions.some(text => text.includes('noteImageAt') && text.includes('00:07')),
    'the image preview shows its timestamp',
  )
  const notePictures = []
  walk(tree, node => {
    if (node.type === 'img' && node.props?.['alt'] === 'noteImage') notePictures.push(node)
  })
  assert.equal(notePictures.length, 1, 'the pasted image is shown in the notes')
  assert.ok(
    notePictures[0].props.src.includes('/notes/image?name=notes-assets%2Fpasted-1.png') &&
      notePictures[0].props.src.includes('meeting=20261209-090000') &&
      notePictures[0].props.src.includes('token=render-token'),
    'the image is served for this meeting with the capability',
  )
  pastedBox.props.onBlur()
  await new Promise(resolve => setTimeout(resolve, 40))
  const savedNote = fetchBodies.filter(call => call.path === '/notes').pop()
  assert.ok(
    JSON.parse(savedNote.body).text.includes('- [00:07] ![图片](notes-assets/pasted-1.png)'),
    'the saved note carries the timestamp and image reference',
  )
  globalThis.FileReader = previousFileReader
  resizePanel(540)
  tree = render()
  assert.equal(separator(), undefined)
  assert.ok(textOf(tree).includes('myNotes'), 'narrowing keeps notes on screen')
  assert.ok(!textOf(tree).includes('deleteSelected'), 'notes never show library actions')
  resizePanel(1000)
  tree = render()
  assert.ok(textOf(tree).includes('myNotes'), 'widening keeps the notes pane selected')
  click(tree, 'tabMeeting')
  tree = render()
  assert.ok(textOf(tree).includes('myNotes'), 'reselecting the meeting leaves the right pane alone')
  // The minutes pane carries its own generate control: with two columns the page
  // tab is the dialogue, so the tab bar's minutes actions are never on screen.
  click(tree, 'minutes')
  tree = render()
  assert.ok(
    buttons(tree).some(item => textOf(item).trim() === 'regenerateMinutes'),
    'a minutes pane with content offers regenerate right on the pane',
  )
  const generateBefore = fetchBodies.filter(call => call.path === '/minutes/generate').length
  click(tree, 'regenerateMinutes')
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(
    fetchBodies.filter(call => call.path === '/minutes/generate').length,
    generateBefore + 1,
    'clicking regenerate asks the engine for new minutes',
  )
  tree = render()
  assert.ok(
    buttons(tree).some(item => textOf(item).trim() === 'stopMinutes'),
    'while generating, the pane offers a stop control',
  )
  const cancelBefore = fetchBodies.filter(call => call.path === '/minutes/cancel').length
  click(tree, 'stopMinutes')
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(
    fetchBodies.filter(call => call.path === '/minutes/cancel').length,
    cancelBefore + 1,
    'stop asks the engine to cancel the run',
  )
  tree = render()
  // A long generation polls the saved meeting. Refresh must be silent: the old
  // minutes stay readable until the response arrives instead of flashing empty.
  let releaseMinutesPoll
  heldDetail = {
    path: `/meetings/${encodeURIComponent(wideId)}`,
    promise: new Promise(resolve => {
      releaseMinutesPoll = resolve
    }),
  }
  engineState.minutesGenerating = true
  tree = render()
  const minutesPoll = hooks.effects.find(
    effect =>
      typeof effect === 'function' &&
      String(effect).includes('viewing.id') &&
      String(effect).includes('setInterval') &&
      String(effect).includes('loadMeeting'),
  )
  assert.ok(minutesPoll, 'viewing a saved meeting during generation has a polling effect')
  const clearMinutesPoll = minutesPoll()
  tree = render()
  assert.ok(
    textOf(tree).includes('一句话总结') && !textOf(tree).includes('minutesEmpty'),
    'a pending refresh keeps the saved minutes visible instead of flashing a loading placeholder',
  )
  releaseMinutesPoll()
  await new Promise(resolve => setTimeout(resolve, 30))
  tree = render()
  assert.ok(textOf(tree).includes('一句话总结'), 'minutes remain visible after the refresh response lands')
  if (typeof clearMinutesPoll === 'function') clearMinutesPoll()
  heldDetail = null
  engineState.minutesGenerating = false
  tree = render()
  delete globalThis.ResizeObserver
  if (buttons(tree).some(item => textOf(item).trim() === 'backToCurrent')) click(tree, 'backToCurrent')
  tree = render()
  await settle()
  tree = render()

  // ── importing a recording: decoded here, streamed to /ingest like a microphone ──
  const importFrames = []
  let importSocketUrl = null
  let importSocket = null
  globalThis.WebSocket = class {
    constructor(url) {
      importSocketUrl = url
      importSocket = this
      this.bufferedAmount = 0
      this.readyState = 1
      setTimeout(() => this.onopen && this.onopen(), 0)
    }
    send(data) {
      importFrames.push(typeof data === 'string' ? JSON.parse(data) : data.byteLength)
      // After the first second of audio the engine reports that its
      // recogniser is behind; the sender must hold the rest until it recovers.
      if (importFrames.length === 2)
        setTimeout(
          () => this.onmessage && this.onmessage({ data: JSON.stringify({ type: 'flow', running: false }) }),
          0,
        )
    }
    close() {}
  }
  // The import decodes through an offline context at the recogniser's rate. A
  // mono file at that rate is streamed as decoded; a wider one is mixed down once.
  let channels = 1
  const offlineContexts = []
  globalThis.window.OfflineAudioContext = class {
    constructor(count, length, rate) {
      this.count = count
      this.length = length
      this.rate = rate
      offlineContexts.push(this)
    }
    async decodeAudioData() {
      return {
        duration: 3,
        numberOfChannels: channels,
        sampleRate: this.rate,
        getChannelData: () => new Float32Array(48000),
      }
    }
    createBufferSource() {
      return { connect() {}, start() {} }
    }
    async startRendering() {
      return { getChannelData: () => new Float32Array(this.length) }
    }
  }
  const importInput = controls(tree, node => node.props?.type === 'file')[0]
  assert.ok(importInput, 'the masthead offers an import when not recording')
  const startsBefore = fetchCalls.filter(call => call === 'POST /start').length
  importInput.props.onChange({
    target: { files: [{ name: 'memo.mp3', arrayBuffer: async () => new ArrayBuffer(16) }], value: 'x' },
  })
  await new Promise(resolve => setTimeout(resolve, 120))
  await settle()
  tree = render()
  assert.equal(
    fetchCalls.filter(call => call === 'POST /start').length,
    startsBefore + 1,
    'an import starts a meeting first',
  )
  assert.ok(
    importSocketUrl && importSocketUrl.includes('/ingest?token='),
    'the audio streams over the ingest socket with the token',
  )
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.deepEqual(
    importFrames,
    [{ type: 'meta', name: 'memo.mp3' }, 32000],
    'the file name travels first, for the meeting metadata, and the sender waits when the engine says the recogniser is behind',
  )
  importSocket.onmessage({ data: JSON.stringify({ type: 'flow', running: true }) })
  await new Promise(resolve => setTimeout(resolve, 120))
  await settle()
  assert.deepEqual(
    importFrames.slice(1, -1),
    [32000, 32000, 32000],
    'three seconds of 16 kHz PCM16, one second per frame, all of them sent once the engine is ready',
  )
  assert.deepEqual(importFrames.at(-1), { type: 'stop' }, 'the import stops the meeting when the audio ends')
  assert.equal(
    controls(tree, node => node.props?.type === 'file').length,
    0,
    'no second import is offered while one is streaming',
  )
  assert.deepEqual(
    offlineContexts.map(context => [context.count, context.length, context.rate]),
    [[1, 1, 16000]],
    "a mono file is decoded at the recogniser's rate and needs no second pass, so no full-length buffer at the file's rate is ever held",
  )
  // A stereo file is mixed down once at the same rate and streamed the same way.
  await new Promise(resolve => setTimeout(resolve, 1800))
  tree = render()
  await settle()
  channels = 2
  importFrames.length = 0
  const stereoInput = controls(tree, node => node.props?.type === 'file')[0]
  assert.ok(stereoInput, 'the import is offered again once the first file is done')
  stereoInput.props.onChange({
    target: { files: [{ name: 'stereo.m4a', arrayBuffer: async () => new ArrayBuffer(16) }], value: 'x' },
  })
  await new Promise(resolve => setTimeout(resolve, 120))
  await settle()
  importSocket.onmessage({ data: JSON.stringify({ type: 'flow', running: true }) })
  await new Promise(resolve => setTimeout(resolve, 200))
  await settle()
  assert.deepEqual(
    offlineContexts.slice(1).map(context => [context.count, context.length, context.rate]),
    [
      [1, 1, 16000],
      [1, 48000, 16000],
    ],
    'decoded at 16 kHz, then mixed down to three seconds of mono at 16 kHz',
  )
  assert.deepEqual(
    importFrames.filter(frame => frame === 32000).length,
    3,
    'and the mix is streamed as the same three seconds of PCM16',
  )
  assert.deepEqual(importFrames.at(-1), { type: 'stop' })
  globalThis.WebSocket = undefined
  delete globalThis.window.OfflineAudioContext

  console.log('client render: all assertions passed')
} catch (error) {
  failure = error
} finally {
  globalThis.URL.createObjectURL = realCreateUrl
  globalThis.URL.revokeObjectURL = realRevokeUrl
  for (const cleanup of hooks.cleanups) {
    try {
      cleanup()
    } catch {}
  }
  for (const dispose of disposers) {
    try {
      dispose()
    } catch {}
  }
}
if (failure) {
  console.error('client render: FAILED')
  console.error(failure.message)
  console.error(
    String(failure.stack || '')
      .split('\n')
      .slice(1, 4)
      .join('\n'),
  )
  process.exit(1)
}
process.exit(0)
