/**
 * The minutes request/result handshake. The host owns model calls; this service
 * only tracks which meeting was requested, generation state and the last error.
 */
import { sep } from 'node:path'

/** Build the handshake state for one runtime. */
export function createMinutesService() {
  const service = {}
  let request = 0
  let requestDir = null
  let generating = false
  let cancelling = false
  let progress = null
  let error = null

  /** Flat fields projected into `/state`; names stay aligned with the old shape. */
  service.view = () => ({ request, requestDir, generating, error, cancelling, progress })
  service.isGenerating = () => generating
  service.setGenerating = value => {
    generating = value === true
    if (!generating) {
      cancelling = false
      progress = null
    }
    return generating
  }
  /** Ask the host to stop the run in flight. It clears the state once it unwinds. */
  service.requestCancel = () => {
    if (!generating) return false
    cancelling = true
    return true
  }
  /** Bounded stage feedback for the generating button (draft/verify parts done). */
  service.setProgress = value => {
    if (!generating) return null
    const stage = value && (value.stage === 'verify' || value.stage === 'draft') ? value.stage : ''
    if (!stage) return progress
    const total = Math.max(0, Math.trunc(Number(value.total) || 0))
    const done = Math.max(0, Math.min(total, Math.trunc(Number(value.done) || 0)))
    progress = { stage, done, total }
    return progress
  }
  /**
   * Register a manual request for a meeting directory. It is queued for the
   * host immediately, so the UI must stop offering a second click at once.
   */
  service.request = dir => {
    request += 1
    requestDir = dir
    generating = true
    cancelling = false
    progress = null
    error = null
    return request
  }
  /**
   * Record the host's answer. An error is scoped to its directory; a success
   * clears only that directory's error and consumes only the matching request.
   */
  service.recordGenerated = ({ dir = null, currentDir = null, error: message = null, cancelled = false } = {}) => {
    const consumes = !dir || dir === requestDir
    if (consumes) {
      requestDir = null
      generating = false
      cancelling = false
      progress = null
    }
    if (cancelled) {
      if (!dir || error?.dir === dir) error = null
    } else if (typeof message === 'string' && message) {
      error = { dir: dir ?? currentDir, message: message.slice(0, 300), at: Date.now() }
    } else if (!dir || error?.dir === dir) {
      error = null
    }
  }
  /** Clear pending request/error state that points into a deleted meeting tree. */
  service.forgetMeeting = dir => {
    if (typeof dir !== 'string' || !dir) return
    const under = path => typeof path === 'string' && (path === dir || path.startsWith(dir + sep))
    if (under(requestDir)) {
      requestDir = null
      generating = false
      cancelling = false
      progress = null
    }
    if (under(error?.dir)) error = null
  }

  return service
}
