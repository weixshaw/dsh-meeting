/**
 * Which audio sources a recording captures.
 *
 * The microphone records the room, the system audio (internal recording)
 * records what the computer plays. Either can be off: microphone off means
 * system audio only, and the page then never asks for the microphone at all.
 * The returned `sources` are the track channels the capture sends, in order.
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
