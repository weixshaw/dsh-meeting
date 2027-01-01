/**
 * The live-caption overlay side of the engine: the build path the host resolves,
 * the handshake the Swift overlay uses, its launch flags, the state it exposes
 * in `/state`, and the failure paths that used to be silent (or fatal).
 *
 *   node tools/test-sidecars.mjs
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { DEFAULT_SETTINGS, applySettingsPatch } from '../engine/settings-store.js'
import { createSidecars } from '../engine/sidecars.js'
import { settingsRoutes } from '../engine/routes/settings.js'
import { buildStateView } from '../engine/state-view.js'
import { createRuntimeState } from '../engine/runtime-state.js'
import { createMinutesService } from '../engine/minutes-state.js'
import { createRefinementService } from '../engine/refine-state.js'
import { sidecarPaths } from '../lib/platform.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

// —— Build path: the host, the build script, the manifest and the Swift source agree ——
const paths = sidecarPaths(ROOT)
assert.equal(
  paths.overlay,
  join(ROOT, 'sidecar', 'macos', 'MeetingOverlay.app', 'Contents', 'MacOS', 'MeetingOverlay'),
  'the host launches the overlay executable inside the built app bundle',
)
assert.ok(existsSync(paths.overlay), 'the overlay bundle the host resolves is present in the build output')
assert.doesNotThrow(() => accessSync(paths.overlay, constants.X_OK), 'the overlay executable has its exec bit')
const manifest = JSON.parse(readFileSync(join(ROOT, 'sidecar', 'macos', 'macos-manifest.json'), 'utf8'))
const overlayDigest = createHash('sha256').update(readFileSync(paths.overlay)).digest('hex')
assert.equal(overlayDigest, manifest.sha256['MeetingOverlay.app'], 'the checked-in overlay matches the build manifest')
const buildScript = readFileSync(join(ROOT, 'scripts', 'build-macos-sidecars.sh'), 'utf8')
assert.ok(buildScript.includes('build_app MeetingOverlay 12.0'), 'the build script still builds the overlay')
assert.ok(
  buildScript.includes('binary="$app/Contents/MacOS/$name"'),
  'the build script writes the executable where sidecarPaths looks for it',
)
const swift = readFileSync(join(ROOT, 'sidecar', 'macos', 'MeetingOverlay', 'MeetingOverlay.swift'), 'utf8')
for (const marker of [
  'components.path = "/ingest"',
  'components.path = "/captions"',
  'URLQueryItem(name: "token"',
  'case "caption":',
  'case "status":',
]) {
  assert.ok(swift.includes(marker), `the overlay still speaks the engine protocol (${marker})`)
}

const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-sidecars-'))
const overlayFile = join(dir, 'MeetingOverlay')
writeFileSync(overlayFile, '')

const makeChild = pid => {
  const child = new EventEmitter()
  child.pid = pid
  child.killed = 0
  child.kill = () => {
    child.killed += 1
  }
  return child
}

const makeRuntime = ({ stateStatus = 'idle', spawnProcess: customSpawn, ...overrides } = {}) => {
  const state = createRuntimeState()
  state.status = stateStatus
  state.dir = stateStatus === 'recording' ? '/tmp/sidecar-test-meeting' : null
  const settings = { ...DEFAULT_SETTINGS, overlayScale: 1.25, overlayDrag: true }
  const broadcasts = []
  const spawned = []
  const runtime = {
    port: 41871,
    token: 'test-token',
    state,
    settings,
    overlayPath: overlayFile,
    overlayProcess: null,
    overlayLineCount: () => 4,
    broadcast: message => broadcasts.push(message),
    settingsStore: { patch: patch => applySettingsPatch(settings, patch), save: () => {} },
    translate: { retarget: () => {} },
    capabilities: { invalidate: () => {} },
    ...overrides,
  }
  const spawnProcess =
    customSpawn ||
    ((path, args, options) => {
      const child = makeChild(52000 + spawned.length)
      spawned.push({ path, args, options, child })
      return child
    })
  const sidecars = createSidecars(runtime, { spawnProcess })
  runtime.sidecars = sidecars
  return { runtime, sidecars, spawned, broadcasts, state, settings }
}

const stateViewFor = env =>
  buildStateView({
    state: env.state,
    settings: env.settings,
    capabilities: {},
    support: { platform: 'darwin', arch: 'arm64', recut: true, overlay: true, systemAudio: true },
    translation: null,
    retranslate: null,
    recut: { active: false, progress: null },
    speakerJob: { active: false, dir: null, revision: 0, progress: null },
    minutes: createMinutesService().view(),
    refinement: createRefinementService().view(),
    remoteAudioState: env.sidecars.view(),
    overlayState: env.sidecars.overlayView(),
    downloadState: null,
    overlayLines: 4,
    caps: { stateCaptionWindow: 300 },
  })

try {
  // —— A missing helper is reported at once instead of a silent early return ——
  {
    const missingState = createRuntimeState()
    const missingSettings = { ...DEFAULT_SETTINGS }
    const missing = createSidecars({
      port: 41872,
      token: 'test-token',
      state: missingState,
      settings: missingSettings,
      overlayPath: '',
      overlayProcess: null,
      overlayLineCount: () => 3,
      broadcast: () => {},
    })
    assert.equal(missing.overlayView().status, 'unavailable', 'no helper path is unavailable from the start')
    assert.equal(missing.overlayView().reason, 'helper-missing')
    assert.deepEqual(
      missing.view(),
      { port: null, token: null, audio: { status: 'off' } },
      'the remote-audio view keeps its long-standing enumerable shape',
    )
    missing.ensureOverlay(true)
    assert.equal(missing.overlayView().status, 'unavailable')
    const missingView = buildStateView({
      state: missingState,
      settings: missingSettings,
      capabilities: {},
      support: { platform: 'darwin', arch: 'arm64', recut: true, overlay: false, systemAudio: true },
      translation: null,
      retranslate: null,
      recut: { active: false, progress: null },
      speakerJob: { active: false, dir: null, revision: 0, progress: null },
      minutes: createMinutesService().view(),
      refinement: createRefinementService().view(),
      remoteAudioState: missing.view(),
      overlayState: missing.overlayView(),
      downloadState: null,
      overlayLines: 3,
      caps: { stateCaptionWindow: 300 },
    })
    assert.deepEqual(missingView.overlay, { status: 'unavailable', reason: 'helper-missing' })
  }

  // —— Launch, running state, unexpected exit, restart and stop ——
  const env = makeRuntime({ stateStatus: 'recording' })
  assert.deepEqual(env.sidecars.overlayView(), { status: 'off' })
  assert.equal(Object.keys(env.sidecars.view()).includes('overlay'), false)
  env.sidecars.ensureOverlay(true)
  assert.equal(env.spawned.length, 1, 'recording launches the overlay')
  assert.equal(env.spawned[0].path, overlayFile)
  assert.deepEqual(
    env.spawned[0].args,
    ['--port', '41871', '--scale', '1.25', '--drag', '1', '--lines', '4'],
    'the overlay receives the engine port and the current geometry flags, but not the capability as an argument',
  )
  assert.equal(env.spawned[0].options.stdio, 'ignore')
  assert.equal(env.spawned[0].options.detached, false)
  assert.equal(
    env.spawned[0].options.env.DSH_MEETING_TOKEN,
    'test-token',
    'the capability is handed to the overlay in its environment, where no ps prints it',
  )
  assert.equal(env.runtime.overlayProcess, env.spawned[0].child)
  assert.deepEqual(env.sidecars.overlayView(), { status: 'starting', pid: 52000 })
  assert.equal(env.broadcasts.at(-1).type, 'status', 'a state change wakes polling readers with a status event')
  env.spawned[0].child.emit('spawn')
  assert.deepEqual(env.sidecars.overlayView(), { status: 'running', pid: 52000 })
  const liveView = stateViewFor(env)
  assert.deepEqual(liveView.overlay, { status: 'running', pid: 52000 }, '/state carries the overlay state')
  assert.ok(JSON.stringify(liveView).includes('"overlay"'), 'the state projection serializes it for the page')
  env.sidecars.ensureOverlay(true)
  assert.equal(env.spawned.length, 1, 'ensuring a running overlay does not spawn a second one')

  env.spawned[0].child.emit('exit', 3, null)
  assert.equal(env.runtime.overlayProcess, null)
  assert.deepEqual(env.sidecars.overlayView(), { status: 'failed', reason: 'helper-exited-3' })
  assert.equal(stateViewFor(env).overlay.reason, 'helper-exited-3')

  env.sidecars.ensureOverlay(true)
  assert.equal(env.spawned.length, 2, 'the next ensure starts a fresh helper after a failure')
  assert.equal(env.sidecars.overlayView().status, 'starting')
  const second = env.spawned[1]
  second.child.emit('spawn')
  assert.deepEqual(env.sidecars.overlayView(), { status: 'running', pid: 52001 })
  env.spawned[0].child.emit('exit', 1, null)
  assert.equal(env.runtime.overlayProcess, second.child, 'a stale exit does not clear the newer reference')
  assert.equal(env.sidecars.overlayView().status, 'running', 'a stale exit does not overwrite the newer state')

  env.sidecars.ensureOverlay(false)
  assert.equal(second.child.killed, 1, 'stopping kills the tracked child')
  assert.equal(env.runtime.overlayProcess, null)
  assert.deepEqual(env.sidecars.overlayView(), { status: 'off' })
  second.child.emit('exit', null, 'SIGTERM')
  assert.deepEqual(env.sidecars.overlayView(), { status: 'off' }, 'an explicit stop is not reported as a failure')

  env.settings.overlayEnabled = false
  env.sidecars.ensureOverlay(true)
  assert.equal(env.spawned.length, 2, 'the overlay setting still vetoes the launch')
  assert.deepEqual(env.sidecars.overlayView(), { status: 'disabled' })
  env.settings.overlayEnabled = true
  env.sidecars.ensureOverlay(true)
  assert.equal(env.spawned.length, 3)
  const third = env.spawned[2]
  third.child.emit('spawn')
  assert.equal(env.sidecars.overlayView().status, 'running')

  // A spawn error must not be an uncaught EventEmitter error: it is a readable state.
  third.child.emit('error', new Error('spawn EACCES'))
  assert.equal(env.runtime.overlayProcess, null)
  assert.deepEqual(env.sidecars.overlayView(), { status: 'failed', reason: 'spawn-failed: spawn EACCES' })
  third.child.emit('exit', null, 'SIGTERM')
  assert.equal(env.sidecars.overlayView().status, 'failed', 'a late exit does not mask the spawn error')

  // A clean exit (the window closed itself) returns to off, not a failure.
  const clean = makeRuntime({ stateStatus: 'recording' })
  clean.sidecars.ensureOverlay(true)
  clean.spawned[0].child.emit('spawn')
  assert.equal(clean.sidecars.overlayView().status, 'running')
  clean.spawned[0].child.emit('exit', 0, null)
  assert.equal(clean.runtime.overlayProcess, null)
  assert.deepEqual(clean.sidecars.overlayView(), { status: 'off' }, 'a clean overlay exit is not a failure')

  // Spawn can also throw synchronously; that becomes the same failed state.
  const thrower = makeRuntime({
    stateStatus: 'recording',
    spawnProcess: () => {
      throw new Error('boom')
    },
  })
  thrower.sidecars.ensureOverlay(true)
  assert.equal(thrower.runtime.overlayProcess, null)
  assert.deepEqual(thrower.sidecars.overlayView(), { status: 'failed', reason: 'spawn-failed: boom' })

  // —— The settings route restarts through the service, keeping its state truthful ——
  const routeEnv = makeRuntime({ stateStatus: 'recording' })
  routeEnv.sidecars.ensureOverlay(true)
  const overlayRoute = settingsRoutes.find(route => route.method === '*')
  const patch = payload =>
    new Promise(resolve => {
      const req = Readable.from([Buffer.from(JSON.stringify(payload))])
      req.headers = {}
      const res = {
        statusCode: 0,
        writeHead(code) {
          this.statusCode = code
        },
        end(text) {
          resolve({ status: this.statusCode, body: JSON.parse(text) })
        },
      }
      overlayRoute.handler(routeEnv.runtime, req, res)
    })
  assert.equal((await patch({ overlayScale: 1.2 })).status, 200)
  assert.equal(routeEnv.spawned[0].child.killed, 1, 'a geometry change stops the old overlay')
  assert.equal(routeEnv.spawned.length, 2, 'a geometry change starts a fresh overlay while recording')
  assert.equal(routeEnv.runtime.overlayProcess, routeEnv.spawned[1].child)
  assert.equal(routeEnv.sidecars.overlayView().status, 'starting')
  routeEnv.spawned[1].child.emit('spawn')
  assert.equal(routeEnv.sidecars.overlayView().status, 'running')
  assert.equal((await patch({ overlayEnabled: false })).status, 200)
  assert.equal(routeEnv.spawned[1].child.killed, 1)
  assert.equal(
    routeEnv.sidecars.overlayView().status,
    'disabled',
    'switching the overlay off reports disabled, not a failure',
  )
  assert.equal(routeEnv.state.status, 'recording', 'the meeting keeps recording without its overlay window')
  assert.equal((await patch({ overlayEnabled: true })).status, 200)
  assert.equal(routeEnv.spawned.length, 3, 'switching it back on during a recording starts a window')
  assert.equal(routeEnv.sidecars.overlayView().status, 'starting')
  routeEnv.spawned[2].child.emit('spawn')
  routeEnv.state.status = 'idle'
  assert.equal((await patch({ overlayLines: 5 })).status, 200)
  assert.equal(routeEnv.spawned[2].child.killed, 1, 'an idle geometry change closes a leftover window')
  assert.equal(routeEnv.sidecars.overlayView().status, 'off')
  assert.equal(routeEnv.spawned.length, 3, 'an idle geometry change does not open a window')
  assert.equal((await patch({ overlayEnabled: false })).status, 200)
  assert.equal(routeEnv.sidecars.overlayView().status, 'disabled')
  assert.equal((await patch({ overlayEnabled: true })).status, 200)
  assert.equal(routeEnv.sidecars.overlayView().status, 'off')
  assert.equal(routeEnv.spawned.length, 3, 'enabling while idle waits for the next recording')
  routeEnv.state.status = 'recording'
  routeEnv.sidecars.ensureOverlay(true)
  assert.equal(routeEnv.spawned.length, 4, 'the next recording launches the overlay')
  assert.equal(routeEnv.sidecars.overlayView().status, 'starting')

  console.log('sidecars: overlay path, launch, state and failure assertions passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
