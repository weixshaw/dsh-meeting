/** Quick meeting controls: source choices, overlay and model settings without opening the dialog. */
import assert from 'node:assert/strict'
import * as design from '../src/client/design.js'
import { createQuickControls } from '../src/client/quick-controls.js'

const React = {
  Fragment: 'Fragment',
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
}
const textOf = node => {
  if (node == null || typeof node === 'boolean') return ''
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (typeof node !== 'object') return String(node)
  return textOf(node.children)
}
const all = (tree, predicate) => {
  const found = []
  const walk = node => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) return node.forEach(walk)
    if (predicate(node)) found.push(node)
    walk(node.children)
  }
  walk(tree)
  return found
}
let patches = []
const patch = value => {
  patches.push(value)
  return Promise.resolve(true)
}
const t = key => key
const modelSelect = ({ t, value, settingKey, routes, onPatch }) =>
  React.createElement('select', {
    'aria-label': 'model:' + settingKey,
    value,
    'data-routes': routes.length,
    onChange: event => onPatch({ [settingKey]: event.target.value }),
  })
let renderCatalog = []
const Quick = createQuickControls({ React, h: React.createElement, design, modelSelect })
let settings = {
  micEnabled: true,
  remoteMeeting: false,
  asrEngine: 'sensevoice',
  asrBaseUrl: 'http://127.0.0.1:8000',
  asrModel: '',
  overlayEnabled: true,
  translateTo: [],
  minutesModel: 'auto',
  translateModel: 'auto',
}
const state = { status: 'idle', llmRoutes: [{ provider: 'p', model: 'm', name: 'M' }] }
const render = (extra = {}) => {
  const tree = Quick({
    t,
    settings,
    state,
    routes: state.llmRoutes,
    onPatch: patch,
    onOpenSettings: () => {},
    recording: false,
    recognitionModels: renderCatalog,
    ...extra,
  })
  return tree
}
const button = (tree, label) => all(tree, node => node.type === 'button' && textOf(node).trim() === label)[0]
const checkbox = (tree, label = 'quickOverlay') =>
  all(tree, node => node.type === 'input' && node.props.type === 'checkbox' && node.props['aria-label'] === label)[0]

let tree = render()
assert.equal(button(tree, 'quickSourceMic').props['aria-pressed'], 'true', 'microphone alone shows as selected')
button(tree, 'quickSourceSystem').props.onClick()
assert.deepEqual(patches.pop(), { micEnabled: false, remoteMeeting: true })
button(tree, 'quickSourceBoth').props.onClick()
assert.deepEqual(patches.pop(), { micEnabled: true, remoteMeeting: true })
patches = []
button(tree, 'quickSourceMic').props.onClick()
assert.equal(patches.length, 0, 'clicking the active source does not save anything')
checkbox(tree).props.onChange({ target: { checked: false } })
assert.deepEqual(patches.pop(), { overlayEnabled: false }, 'floating captions can be toggled inline')
assert.equal(checkbox(tree, 'translateEnabled').props.checked, false, 'translation is off by default')
checkbox(tree, 'translateEnabled').props.onChange({ target: { checked: true } })
assert.deepEqual(patches.pop(), { translateTo: ['zh'] }, 'turning translation on selects a sensible default target')
settings.translateTo = ['zh']
tree = render()
assert.equal(checkbox(tree, 'translateEnabled').props.checked, true)
checkbox(tree, 'translateEnabled').props.onChange({ target: { checked: false } })
assert.deepEqual(patches.pop(), { translateTo: [] }, 'turning translation off stops the translation target list')
settings.translateTo = []

// Recognition is selected as a concrete model; the same choice saves its engine.
const catalog = [
  { id: 'Qwen3-ASR-1.7B-8bit', model_type: 'audio_stt' },
  { id: 'Hy-MT3-1.8B', model_type: 'llm' },
  { id: 'Qwen4-35B-A3B', model_type: 'vlm' },
]
renderCatalog = catalog
const engine = (tree = render()) =>
  all(tree, node => node.type === 'select' && node.props['aria-label'] === 'quickModelLabel')[0]
const optionValues = tree => all(tree, node => node.type === 'option').map(node => String(node.props.value))
assert.equal(engine().props.value, 'local:sensevoice')
assert.deepEqual(
  optionValues(engine()),
  [
    'local:sensevoice',
    'remote:',
    'remote:Qwen3-ASR-1.7B-8bit',
    'remote:Hy-MT3-1.8B',
    'remote:Qwen4-35B-A3B',
    'configure-remote',
  ],
  'speech models first; automatic discovery, all service models and the remote API entry remain available',
)
engine().props.onChange({ target: { value: 'remote:Qwen3-ASR-1.7B-8bit' } })
assert.deepEqual(
  patches.at(-1),
  { asrEngine: 'openai-http', asrModel: 'Qwen3-ASR-1.7B-8bit' },
  'choosing an external model saves both engine and model',
)
settings.asrEngine = 'openai-http'
settings.asrModel = 'Qwen3-ASR-1.7B-8bit'
assert.equal(engine().props.value, 'remote:Qwen3-ASR-1.7B-8bit')
patches = []
engine().props.onChange({ target: { value: 'local:sensevoice' } })
assert.deepEqual(patches.at(-1), { asrEngine: 'sensevoice' }, 'selecting local SenseVoice switches only the engine')
settings.asrEngine = 'sensevoice'
settings.asrModel = ''
patches = []
engine().props.onChange({ target: { value: 'remote:Qwen4-35B-A3B' } })
assert.equal(patches.at(-1).asrModel, 'Qwen4-35B-A3B', 'the user can still pick any model the server lists')
settings.asrEngine = 'openai-http'
settings.asrModel = 'custom-whisper'
assert.ok(
  optionValues(engine()).includes('remote:custom-whisper'),
  'a configured model missing from the list stays visible',
)
assert.deepEqual(
  optionValues(engine()).slice(0, 3),
  ['local:sensevoice', 'remote:custom-whisper', 'remote:'],
  'the configured model stays first among remote choices, followed by remote auto',
)
settings.asrEngine = 'sensevoice'
settings.asrModel = ''
patches = []
engine().props.onChange({ target: { value: 'remote:' } })
assert.deepEqual(patches.at(-1), { asrEngine: 'openai-http', asrModel: '' }, 'remote auto can be chosen explicitly')
settings.asrEngine = 'openai-http'
settings.asrModel = ''
assert.equal(engine().props.value, 'remote:')
assert.ok(optionValues(engine()).includes('remote:'), 'the selected remote auto mode is shown in the picker')
settings.asrEngine = 'sensevoice'
settings.asrModel = ''

// No service address means no external choices; an existing external config stays visible but blocked.
settings.asrEngine = 'openai-http'
settings.asrModel = 'Qwen3-ASR-1.7B-8bit'
settings.asrBaseUrl = ''
assert.equal(engine().props.disabled, false, 'the selector is not locked: local SenseVoice stays reachable')
assert.deepEqual(
  optionValues(engine()),
  ['local:sensevoice', 'remote:Qwen3-ASR-1.7B-8bit', 'configure-remote'],
  'the saved remote model is marked disabled without a usable address; other remote accesses stay available',
)
assert.equal(
  all(engine(), node => node.type === 'option' && node.props.value === 'remote:Qwen3-ASR-1.7B-8bit')[0].props.disabled,
  true,
)
patches = []
engine().props.onChange({ target: { value: 'local:sensevoice' } })
assert.deepEqual(patches.at(-1), { asrEngine: 'sensevoice' }, 'the user can escape a broken remote configuration')
let settingsOpened = 0
engine(render({ onOpenSettings: () => (settingsOpened += 1) })).props.onChange({
  target: { value: 'configure-remote' },
})
assert.equal(settingsOpened, 1, 'the remote API entry opens Settings')
settings.asrBaseUrl = 'http://127.0.0.1:8000'
settings.asrEngine = 'sensevoice'
settings.asrModel = ''

// The disclosure carries the device / chat model choices, without requesting a microphone.
const model = key => all(render(), node => node.type === 'select' && node.props['aria-label'] === 'model:' + key)[0]
assert.ok(model('minutesModel') && model('translateModel'))
assert.ok(
  textOf(render()).includes('liveTranslateModel'),
  'the live translation model is visible without expanding More settings',
)
assert.equal(
  all(render(), node => node.type === 'select' && node.props['aria-label'] === 'model:translateModel').length,
  1,
  'the live model selector is not duplicated in the details panel',
)
model('translateModel').props.onChange({ target: { value: 'local|fast' } })
assert.deepEqual(
  patches.at(-1),
  { translateModel: 'local|fast' },
  'choosing a live translation model saves it directly',
)
model('minutesModel').props.onChange({ target: { value: 'p|m' } })
assert.deepEqual(patches.at(-1), { minutesModel: 'p|m' })
assert.equal(
  all(render(), node => node.props && node.props['aria-label'] === 'quickExternalAsrModel').length,
  0,
  'recognition models are not duplicated as a free-text field',
)

// Recording locks source and recognition controls, but caption visibility stays available.
settings.micEnabled = true
settings.remoteMeeting = true
let locked = render({ recording: true })
for (const key of ['quickSourceMic', 'quickSourceSystem', 'quickSourceBoth']) {
  assert.equal(button(locked, key).props.disabled, true)
}
assert.equal(engine(locked).props.disabled, true)
assert.equal(checkbox(locked, 'translateEnabled').props.checked, false)
checkbox(locked, 'translateEnabled').props.onChange({ target: { checked: true } })
assert.deepEqual(patches.pop(), { translateTo: ['zh'] }, 'translation can still be switched on or off during a meeting')
assert.equal(checkbox(locked).props.checked, true)
assert.equal(checkbox(locked).props.disabled, undefined, 'the overlay can still be switched during a meeting')
patches = []
checkbox(locked).props.onChange({ target: { checked: false } })
assert.deepEqual(patches.pop(), { overlayEnabled: false })
console.log('quick controls: all assertions passed')
