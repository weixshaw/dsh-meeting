/**
 * Where the meeting library lives, and how it moves when the user chooses a
 * different folder. The engine root (`--root`) is otherwise a fixed path under
 * the DSH data directory; recordings are large, so the user may keep the whole
 * library inside a notes vault instead.
 *
 * The chosen folder is the `meetingsDir` setting in settings.json. Because the
 * engine process is started with the root as an argument, a change takes effect
 * after DSH restarts; at startup the existing library is moved there before the
 * engine process starts, and `.meetings-location.json` remembers the current
 * root so a later change knows what to move. `meetings-move.json` is a one-time
 * request used to preseed a move without editing the engine-owned settings file
 * while an older process is still running; it is consumed on the next start.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { loadSettings, saveSettings, settingsPath } from '../engine/settings-store.js'

/** Remembers the root actually used at the last startup. */
export const MEETINGS_LOCATION_MARKER = '.meetings-location.json'
/** Optional one-time `{ to }` move request, consumed after a successful move. */
export const MEETINGS_MOVE_REQUEST = 'meetings-move.json'

const readJson = path => {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

const absoluteDir = value => {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed || !isAbsolute(trimmed)) return ''
  return resolve(trimmed)
}

const inside = (parent, child) => {
  const rel = relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

const writeMarker = (path, root) => {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ version: 1, root }, null, 2)}\n`)
  renameSync(temporary, path)
}

/** Move every meeting (and the library root itself) to a new folder. */
export function relocateMeetings(from, to, log = () => {}) {
  const source = resolve(from)
  const target = resolve(to)
  if (source === target) {
    mkdirSync(target, { recursive: true })
    return false
  }
  if (!existsSync(source)) {
    mkdirSync(target, { recursive: true })
    return false
  }
  if (inside(source, target)) throw new Error('the destination is inside the current meetings folder')
  if (inside(target, source)) throw new Error('the destination contains the current meetings folder')
  if (existsSync(target)) {
    if (!statSync(target).isDirectory()) throw new Error('the destination is not a directory')
    if (readdirSync(target).length > 0) throw new Error('the destination folder is not empty')
    rmdirSync(target)
  }
  mkdirSync(dirname(target), { recursive: true })
  try {
    renameSync(source, target)
    log(`meetings moved from ${source} to ${target}`)
    return true
  } catch (error) {
    if (error.code !== 'EXDEV') throw error
  }
  // A different volume cannot be renamed; copy beside the destination first so
  // a crash never leaves a half-populated target that looks like the library.
  const staging = `${target}.moving-${process.pid}-${randomUUID()}`
  try {
    cpSync(source, staging, { recursive: true, preserveTimestamps: true, force: false, errorOnExist: true })
    renameSync(staging, target)
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    throw error
  }
  try {
    rmSync(source, { recursive: true, force: true })
  } catch (error) {
    log(`copied meetings to ${target} but could not remove ${source}: ${error.message}`)
  }
  log(`meetings copied from ${source} to ${target}`)
  return true
}

/** Read the root remembered from the last successful startup, or ''. */
export function readMeetingsLocation(dataRoot) {
  const marker = readJson(join(dataRoot, MEETINGS_LOCATION_MARKER))
  return absoluteDir(marker?.root)
}

/**
 * Resolve the effective meetings root before the engine starts, moving the
 * existing library when the configured folder changed.
 *
 * @param {{dataRoot: string, defaultRoot: string, log?: (message: string) => void}} options
 * @returns {{root: string, previous: string, moved: boolean, settingsFile: string}}
 */
export function prepareMeetingsRoot({ dataRoot, defaultRoot, log = () => {} }) {
  mkdirSync(dataRoot, { recursive: true })
  const fallback = resolve(defaultRoot)
  const settingsFile = settingsPath(dataRoot)
  let settings = null
  try {
    settings = loadSettings(settingsFile)
  } catch (error) {
    log(`meetings location: cannot read settings.json: ${error.message}`)
  }
  const marker = readJson(join(dataRoot, MEETINGS_LOCATION_MARKER))
  const previous = absoluteDir(marker?.root) || fallback
  const requestPath = join(dataRoot, MEETINGS_MOVE_REQUEST)
  const requested = absoluteDir(readJson(requestPath)?.to)
  const configured = settings ? absoluteDir(settings.meetingsDir) : ''
  const desired = requested || configured || fallback
  let root = previous
  if (desired !== previous) {
    try {
      relocateMeetings(previous, desired, log)
      root = desired
    } catch (error) {
      // Never switch to an empty/unusable root while the old library exists.
      log(`meetings location: cannot switch to ${desired}: ${error.message}; keeping ${previous}`)
      root = existsSync(previous) ? previous : fallback
    }
  }
  if (requested && root === requested) {
    if (settings) {
      try {
        saveSettings(settingsFile, { ...settings, meetingsDir: requested })
        // saveSettings logs its own failure instead of throwing; only consume
        // the request once the stored setting really names this folder.
        if (absoluteDir(loadSettings(settingsFile).meetingsDir) === requested) {
          rmSync(requestPath, { force: true })
          log(`meetings location: applied ${requested} to settings.json`)
        } else {
          log('meetings location: settings.json did not keep the new meetings folder; will retry next start')
        }
      } catch (error) {
        log(`meetings location: could not save settings.json: ${error.message}`)
      }
    }
  }
  mkdirSync(root, { recursive: true })
  try {
    writeMarker(join(dataRoot, MEETINGS_LOCATION_MARKER), root)
  } catch (error) {
    log(`meetings location: could not remember ${root}: ${error.message}`)
  }
  return { root, previous, moved: root !== previous, settingsFile }
}
