/**
 * Which audio sources a recording captures.
 *
 * The microphone records the room, the system audio records what the computer
 * plays. System-only recordings wait for the helper instead of opening an
 * engine meeting with no channels.
 */
export function captureSources({ micEnabled, remoteMeeting, remoteReady }) {
  const mic = micEnabled !== false
  const remote = remoteMeeting === true && remoteReady === true
  const sources = [...(mic ? ['mic'] : []), ...(remote ? ['remote'] : [])]
  return {
    mic,
    remote,
    sources,
    channels: sources.length,
    trackQuery: sources.length > 0 ? `?tracks=${sources.join(',')}` : '',
  }
}

/** Why Start cannot capture anything yet; null means the configured source is ready. */
export function captureBlocker({ micEnabled, remoteMeeting, remoteStatus, remoteReady }) {
  if (micEnabled !== false) return null
  if (remoteMeeting !== true) return 'no-source'
  if (remoteReady === true || remoteStatus === 'ready') return null
  if (remoteStatus === 'starting') return 'system-starting'
  if (remoteStatus === 'failed') return 'system-failed'
  if (remoteStatus === 'unavailable') return 'system-unavailable'
  return 'system-not-ready'
}
