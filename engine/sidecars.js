/**
 * The two sidecar processes: the caption overlay and the remote-meeting system
 * audio bridge.
 *
 * Both are optional binaries; a missing path simply leaves the corresponding
 * handle null, and a stale child's exit must never clear a newer reference.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Where the macOS helper records its pid so the engine can stop it directly. */
const darwinPidFile = port => join(tmpdir(), `dsh-meeting-system-audio-${port}.pid`)

/** A helper executable as `ps` prints it: the bundle path or its inner binary. */
const SIDECAR_NAME =
  /(?:^|\/)(?:MeetingOverlay|SystemAudio)(?:\.app\/Contents\/MacOS\/(?:MeetingOverlay|SystemAudio))?(?=\s|$)/
const ownsPortPattern = port => new RegExp(`--(?:port|engine-port) ${port}(?![0-9])`)

/**
 * Whether a `ps` line names a helper left behind for this engine's port.
 *
 * The engine's own command line names both helper paths in its `--overlay` and
 * `--system-audio` arguments together with `--port`, so it matches the two
 * patterns as well. It is excluded by pid, the one thing it cannot fake: until
 * that exclusion, the sweep SIGTERM'd the engine itself on start-up, before it
 * had installed a handler, which is an exit with no code and no output at all.
 *
 * @param {string} command the `ps` command column
 * @param {number} port this engine's port
 * @param {number} [pid] the pid the line describes
 * @param {number} [ownPid] the engine's pid
 * @returns {boolean}
 */
export function isStaleSidecarCommand(command, port, pid = 0, ownPid = 0) {
  if (pid && pid === ownPid) return false
  return SIDECAR_NAME.test(command) && ownsPortPattern(port).test(command)
}

/** Stop the helper launched through LaunchServices. Its watchdog also exits on its own. */
function stopDarwinHelper(pidFile) {
  if (!pidFile) return
  try {
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    if (Number.isInteger(pid) && pid > 1) process.kill(pid, 'SIGTERM')
  } catch {
    // Already gone.
  }
  try {
    rmSync(pidFile, { force: true })
  } catch {}
}

/**
 * Kill sidecars left behind by an engine that died without a shutdown: a hard kill
 * skips every exit path, and macOS does not reap the LaunchServices-launched
 * helper with its parent either.
 *
 * Only processes whose command line names this engine's own port are touched, so
 * a second instance on another port is never affected.
 *
 * @param {number} port the port this engine is about to listen on
 */
export function killStaleSidecars(port) {
  try {
    const table = spawnSync('ps', ['-axo', 'pid=,command='], {
      encoding: 'utf8',
      timeout: 10000,
    })
    if (table.error || !table.stdout) return
    for (const line of table.stdout.split('\n')) {
      const match = line.trim().match(/^(\d+)\s+(.+)$/)
      if (!match) continue
      const [, pid, command] = match
      if (!isStaleSidecarCommand(command, port, Number(pid), process.pid)) continue
      try {
        process.kill(Number(pid), 'SIGTERM')
      } catch {}
    }
  } catch {
    // A restricted ps is not fatal: the helpers also watch /state and leave by themselves.
  }
}

/**
 * Build the sidecar service for one runtime.
 *
 * @param {object} runtime
 * @param {{spawnProcess?: typeof spawn}} [deps] injectable for tests
 */
export function createSidecars(runtime, { spawnProcess = spawn } = {}) {
  const service = {}
  let remoteAudioPort = null
  let remoteAudioToken = null
  let remoteAudio = { status: 'off' }
  // What the engine knows about its caption overlay: off | disabled | starting |
  // running | unavailable | failed. The state projector publishes this as
  // `/state.overlay`; failures carry a short `reason` for the page to show.
  // Start from what is knowable before the first recording: a missing helper is
  // already unavailable, and an explicit opt-out is already disabled.
  let overlayState = !(runtime.overlayPath && existsSync(runtime.overlayPath))
    ? { status: 'unavailable', reason: 'helper-missing' }
    : runtime.settings?.overlayEnabled === false
      ? { status: 'disabled' }
      : { status: 'off' }

  /** Publish the helper state the page uses to decide whether remote capture is usable. */
  const setRemoteAudio = (status, reason) => {
    remoteAudio = {
      status,
      ...(reason ? { reason: String(reason).slice(0, 300) } : {}),
    }
  }
  /**
   * Change the overlay state and wake every polling reader once. The existing
   * `status` broadcast is enough: both the page and the overlay treat it as a
   * signal to read `/state` and `/state` now carries this state as `overlay`.
   */
  const setOverlayState = (status, extra = {}) => {
    const next = {
      status,
      ...(extra.reason ? { reason: String(extra.reason).slice(0, 300) } : {}),
      ...(Number.isInteger(extra.pid) && extra.pid > 0 ? { pid: extra.pid } : {}),
    }
    if (JSON.stringify(next) === JSON.stringify(overlayState)) return false
    overlayState = next
    if (typeof runtime.broadcast === 'function') {
      const state = runtime.state ?? {}
      runtime.broadcast({ type: 'status', status: state.status, dir: state.dir })
    }
    return true
  }
  /** Remote capture handshake fields projected into `/state`. */
  service.view = () => ({ port: remoteAudioPort, token: remoteAudioToken, audio: remoteAudio })
  /** Caption-overlay lifecycle, projected into `/state` as `overlay` by the status route. */
  service.overlayView = () => ({ ...overlayState })
  service.remoteAudioStatus = () => remoteAudio.status
  /** Only the currently launched helper's random token may report readiness. */
  service.acceptsToken = supplied => {
    if (typeof supplied !== 'string' || typeof remoteAudioToken !== 'string' || !remoteAudioToken) return false
    const a = Buffer.from(supplied, 'utf8')
    const b = Buffer.from(remoteAudioToken, 'utf8')
    return a.length === b.length && timingSafeEqual(a, b)
  }
  /** Record a status report from the authenticated helper. */
  service.updateRemoteAudio = (status, reason) => setRemoteAudio(status, reason)

  /**
   * Start or stop the overlay sidecar, which draws the live captions.
   *
   * `overlayEnabled` only vetoes starting the window: it is a display setting and
   * never affects the recording pipeline. Passing false always stops a running
   * overlay, so a switch turned off mid-meeting closes the window immediately.
   *
   * The overlay reads its geometry once at spawn. Its lifecycle is therefore
   * observable here: `/state.overlay.status` is off, disabled, starting, running,
   * unavailable or failed, and a failure carries a short `reason`.
   *
   * @param {boolean} running true to run it, false to stop it
   */
  service.ensureOverlay = running => {
    const { settings } = runtime
    const enabled = settings.overlayEnabled !== false
    const available = Boolean(runtime.overlayPath && existsSync(runtime.overlayPath))
    // Stop the current child without reporting its exit as a failure. Clearing
    // the reference first makes the exit handler see a stale child.
    const stopChild = () => {
      const child = runtime.overlayProcess
      if (!child) return
      runtime.overlayProcess = null
      try {
        child.kill()
      } catch {}
    }
    // A missing or unbuilt helper is an observable failure, not a silent no-op.
    // `support.overlay` still tells the page whether the install ships one.
    if (!available) {
      stopChild()
      if (setOverlayState('unavailable', { reason: 'helper-missing' })) {
        console.warn(
          `[engine] caption overlay unavailable: helper-missing${runtime.overlayPath ? ` (${runtime.overlayPath})` : ''}`,
        )
      }
      return
    }
    const visible = running === true && enabled
    if (!visible) {
      stopChild()
      setOverlayState(enabled ? 'off' : 'disabled')
      return
    }
    if (runtime.overlayProcess) return
    let child
    try {
      child = spawnProcess(
        runtime.overlayPath,
        [
          '--port',
          String(runtime.port),
          '--scale',
          String(Number(settings.overlayScale ?? 1) || 1),
          '--drag',
          settings.overlayDrag === true ? '1' : '0',
          '--lines',
          String(runtime.overlayLineCount()),
        ],
        // The capability travels in the environment, which no `ps` prints;
        // the overlay reads `DSH_MEETING_TOKEN`. (Its `--token` argument is
        // only a fallback for an engine that predates this.)
        { stdio: 'ignore', detached: false, env: { ...process.env, DSH_MEETING_TOKEN: runtime.token } },
      )
    } catch (error) {
      const message = error?.message ?? String(error)
      setOverlayState('failed', { reason: `spawn-failed: ${message}` })
      console.error(`[engine] caption overlay could not start: ${message}`)
      return
    }
    runtime.overlayProcess = child
    setOverlayState('starting', { pid: child.pid })
    // A failed spawn emits `error` (and may never emit `exit`). Without this
    // listener Node would turn ENOENT/EACCES into an uncaught exception and
    // take the engine, and the recording in progress, down with the overlay.
    child.on('error', error => {
      if (runtime.overlayProcess !== child) return
      runtime.overlayProcess = null
      const message = error?.message ?? String(error)
      setOverlayState('failed', { reason: `spawn-failed: ${message}` })
      console.error(`[engine] caption overlay could not start: ${message}`)
    })
    child.on('spawn', () => {
      if (runtime.overlayProcess !== child) return
      setOverlayState('running', { pid: child.pid })
    })
    // A stale child's exit must not clear a newer overlay reference or state.
    child.on('exit', (code, signal) => {
      if (runtime.overlayProcess !== child) return
      runtime.overlayProcess = null
      // Closing the window itself is a clean exit (code 0), not a failure.
      if (code === 0 && !signal) {
        setOverlayState('off')
        return
      }
      const how = code ?? signal ?? 'unknown'
      setOverlayState('failed', { reason: `helper-exited-${how}` })
      console.error(`[engine] caption overlay exited (${how})`)
    })
  }

  /**
   * Start or stop the system-audio sidecar.
   *
   * It is spawned only when the setting is on and the binary shipped; a missing
   * binary simply leaves remoteAudioPort null.
   *
   * @param {boolean} running true to run it, false to stop it
   */
  service.ensureSystemAudio = running => {
    const { state } = runtime
    const pidFile = darwinPidFile(runtime.port)
    if (!runtime.systemAudioPath || !existsSync(runtime.systemAudioPath)) {
      remoteAudioPort = null
      remoteAudioToken = null
      setRemoteAudio('unavailable', 'helper-missing')
      return
    }
    if (running && !runtime.systemAudioProcess) {
      // Shared only between this engine and the helper it just launched. It is
      // exposed through /state, which the loopback-only engine already trusts.
      const token = randomBytes(24).toString('base64url')
      // LaunchServices gives the helper its own responsible-process identity, which
      // the Audio Recording TCC permission requires; a direct child would be
      // attributed to the DSH app and its Info.plist instead.
      try {
        rmSync(pidFile, { force: true })
      } catch {}
      const child = spawnProcess(
        '/usr/bin/open',
        [
          '-n',
          '-W',
          '-a',
          runtime.systemAudioPath,
          '--args',
          '--port',
          String(runtime.port + 1),
          '--engine-port',
          String(runtime.port),
          '--pid-file',
          pidFile,
          '--token',
          token,
        ],
        { stdio: 'ignore' },
      )
      runtime.systemAudioPidFile = pidFile
      runtime.systemAudioProcess = child
      remoteAudioPort = runtime.port + 1
      remoteAudioToken = token
      // The helper reports starting -> ready/failed itself.
      setRemoteAudio('starting')
      runtime.broadcast({ type: 'status', status: state.status, dir: state.dir })
      child.on('error', error => {
        if (runtime.systemAudioProcess !== child) return
        runtime.systemAudioProcess = null
        remoteAudioPort = null
        remoteAudioToken = null
        runtime.systemAudioPidFile = null
        try {
          rmSync(pidFile, { force: true })
        } catch {}
        setRemoteAudio('failed', `spawn-failed: ${error.message}`)
        console.error(`[engine] system audio could not start: ${error.message}`)
        runtime.broadcast({ type: 'status', status: state.status, dir: state.dir })
      })
      // A stale child's exit must not clear a newer sidecar reference.
      child.on('exit', code => {
        if (runtime.systemAudioProcess !== child) return
        runtime.systemAudioProcess = null
        remoteAudioPort = null
        remoteAudioToken = null
        runtime.systemAudioPidFile = null
        try {
          rmSync(pidFile, { force: true })
        } catch {}
        const reported = remoteAudio
        // Keep a more specific failure the helper already reported (denied
        // permission, missing OS support, a tap error) instead of replacing it
        // with a generic exit code.
        if (reported?.status !== 'failed') {
          // This handler only runs for an unexpected exit: an explicit stop
          // clears the process first, so even exit code 0 is a failure.
          setRemoteAudio('failed', `helper-exited-${code ?? 'unknown'}`)
        }
        if (code !== 0) console.error(`[engine] system audio exited (${code})`)
        runtime.broadcast({ type: 'status', status: state.status, dir: state.dir })
      })
    } else if (!running) {
      remoteAudioPort = null
      remoteAudioToken = null
      if (runtime.systemAudioProcess) {
        const child = runtime.systemAudioProcess
        runtime.systemAudioProcess = null
        try {
          child.kill()
        } catch {}
      }
      stopDarwinHelper(runtime.systemAudioPidFile ?? pidFile)
      runtime.systemAudioPidFile = null
      setRemoteAudio('off')
      runtime.broadcast({ type: 'status', status: state.status, dir: state.dir })
    }
  }

  return service
}
