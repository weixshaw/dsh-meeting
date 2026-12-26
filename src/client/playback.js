// One owner for the transport and inline clips. Only the selected recording is decoded.
import { sourceOfCaption } from './speakers.js'

export const PLAYBACK_RATES = Object.freeze([1, 1.25, 1.5, 1.75, 2])

/** The sentence at a time; overlapping tracks prefer the later start, gaps the nearest edge. */
export function captionAtTime(captions, at) {
  let best = null
  let distance = Infinity
  let started = -Infinity
  for (const caption of captions || []) {
    if (caption?.id == null) continue
    const start = Number(caption.t0) || 0
    const end = Math.max(start, Number(caption.t1) || start)
    const gap = at < start ? start - at : at > end ? at - end : 0
    if (gap < distance || (gap === distance && (gap === 0 ? start >= started : gap > 0))) {
      best = caption.id
      distance = gap
      started = start
    }
  }
  return best
}

function createBufferedPlayback(request, notify, failed, makeContext, getCaptions = null) {
  let session = null
  let rate = 1
  let cursor = 0
  let currentCaptionId = null
  const position = () => {
    if (!session?.node) return session?.offset ?? cursor
    return Math.min(session.end, session.offset + (session.context.currentTime - session.started) * rate)
  }
  const captionsFor = s => (getCaptions && getCaptions()) || s.captions || []
  const captionAt = (s, at) => (s.follow || s.captionId == null ? captionAtTime(captionsFor(s), at) : s.captionId)
  const update = () => {
    const at = position()
    currentCaptionId = session ? captionAt(session, at) : currentCaptionId
    notify({ active: Boolean(session), playingId: currentCaptionId, rate, position: at })
  }
  function stop(reset = true, silent = false) {
    const old = session
    const at = position()
    if (reset) {
      cursor = 0
      currentCaptionId = null
    } else if (old) {
      cursor = at
      currentCaptionId = old.captionId == null ? captionAtTime(captionsFor(old), cursor) : old.captionId
    }
    session = null
    if (old) {
      if (old.timer) clearInterval(old.timer)
      old.abort.abort()
      if (old.node) {
        old.node.onended = null
        old.node.stop()
      }
      if (old.context) void old.context.close().catch(() => {})
    }
    if (!silent) update()
  }

  // Exact windows avoid adding a second of duplicate speech at each boundary.
  async function load(s, from) {
    const end = Math.min(from + 30, s.until)
    const path = `/meetings/${encodeURIComponent(s.id)}/clip?t0=${from}&t1=${end}&exact=1`
    const init = { signal: s.abort.signal, cache: 'no-store' }
    let response = await request(path + (s.source ? `&source=${s.source}` : ''), init)
    if (response.status === 404 && s.source) response = await request(path, init)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const data = await response.arrayBuffer()
    if (data.byteLength <= 44) {
      if (from > s.start) return null
      throw new Error('empty')
    }
    const buffer = await s.context.decodeAudioData(data)
    return { buffer, from, end: Math.min(end, from + buffer.duration) }
  }
  function fail(s, error) {
    if (session !== s) return
    stop()
    failed(error.message || error.name)
  }
  function playPart(s, part) {
    if (session !== s) return
    if (!part) return stop()
    const node = s.context.createBufferSource()
    node.buffer = part.buffer
    node.playbackRate.value = rate
    node.connect(s.context.destination)
    s.node = node
    s.offset = part.from
    s.end = part.end
    s.started = s.context.currentTime
    // Prefetch one bounded window. Surface a later error only after this part ends.
    const next =
      part.end < s.until && part.end - part.from >= 29.9 ? load(s, part.end).catch(error => ({ error })) : null
    node.onended = async () => {
      if (session !== s) return
      try {
        const ready = await next
        if (ready?.error) throw ready.error
        playPart(s, ready)
      } catch (error) {
        fail(s, error)
      }
    }
    node.start()
    s.shownId = captionAt(s, position())
    update()
  }
  async function begin(id, caption, captions, startAt, continuing = false) {
    if (!id) return failed('missing')
    stop(true, true)
    const s = {
      id,
      captionId: caption?.id ?? null,
      follow: continuing,
      captions,
      start: startAt,
      offset: startAt,
      // A single sentence preview reads the speaker's own track; continuous playback
      // follows the meeting across both tracks, so it uses the mixed recording.
      source: caption && !continuing ? sourceOfCaption(caption) : null,
      until: caption && !continuing ? caption.t1 + 0.5 : Infinity,
      abort: new AbortController(),
    }
    try {
      // Own the attempt before creating the context, so even a refused audio
      // context takes the same visible error path as a failed download.
      session = s
      // Start the audio context on the click, before authentication or any network wait.
      s.context = makeContext()
      update()
      s.shownId = captionAt(s, startAt)
      // A sentence boundary repaints the row; pausing or speed changes repaint at once.
      s.timer = setInterval(() => {
        if (session !== s) return
        const current = captionAt(s, position())
        if (current !== s.shownId) {
          s.shownId = current
          update()
        }
      }, 250)
      const [, part] = await Promise.all([s.context.resume(), load(s, startAt)])
      playPart(s, part)
    } catch (error) {
      fail(s, error)
    }
  }
  async function start(id, caption, captions = [], options = {}) {
    if (session && (!caption || session.captionId === caption.id) && !options.restart) return stop(Boolean(caption))
    return begin(id, caption, captions, caption ? Math.max(0, caption.t0 - 0.5) : cursor, options.continuing === true)
  }
  /** Jump while playing, or move the paused cursor and matching transcript row. */
  async function seek(id, seconds, captions = []) {
    const value = Number(seconds)
    const target = Number.isFinite(value) ? Math.max(0, value) : 0
    if (session) return begin(id, null, captions, target)
    cursor = target
    currentCaptionId = captionAtTime(captions.length ? captions : (getCaptions && getCaptions()) || [], target)
    update()
  }
  function setRate(next) {
    if (!PLAYBACK_RATES.includes(next) || next === rate) return
    if (session?.node) {
      session.offset = position()
      session.started = session.context.currentTime
      session.node.playbackRate.value = next
    }
    rate = next
    update()
  }
  function cycleRate() {
    setRate(PLAYBACK_RATES[(PLAYBACK_RATES.indexOf(rate) + 1) % PLAYBACK_RATES.length])
  }
  return { start, stop, seek, setRate, cycleRate, position }
}
/**
 * Native media playback preserves pitch while changing speed (Chromium/WebKit/Firefox).
 * It reuses the same bounded authenticated clip requests and cursor model as the
 * AudioBuffer transport, so callers see one interface.
 */
function createMediaPlayback(request, notify, failed, makeMedia, getCaptions = null) {
  let session = null
  let rate = 1
  let cursor = 0
  let currentCaptionId = null
  const captionsFor = s => (getCaptions && getCaptions()) || s.captions || []
  const captionAt = (s, at) => (s.follow || s.captionId == null ? captionAtTime(captionsFor(s), at) : s.captionId)
  const position = () => {
    if (!session) return cursor
    if (!session.playing || !session.audio) return session.offset ?? cursor
    const local = Number(session.audio.currentTime) || 0
    return Math.min(session.end, session.from + local)
  }
  const update = () => {
    const at = position()
    currentCaptionId = session ? captionAt(session, at) : currentCaptionId
    notify({ active: Boolean(session), playingId: currentCaptionId, rate, position: at })
  }
  const applyRate = (audio, next) => {
    if (!audio) return
    // preservesPitch is the standard name; older WebKit/Firefox expose prefixed flags.
    audio.preservesPitch = true
    audio.webkitPreservesPitch = true
    audio.mozPreservesPitch = true
    audio.playbackRate = next
  }
  const revoke = url => {
    if (!url) return
    try {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
    } catch {}
  }
  const cleanupPart = part => {
    if (!part) return
    const audio = part.audio
    if (audio) {
      audio.onended = null
      try {
        audio.pause()
      } catch {}
      try {
        audio.removeAttribute('src')
        if (typeof audio.load === 'function') audio.load()
      } catch {}
    }
    revoke(part.url)
  }
  function stop(reset = true, silent = false) {
    const old = session
    const at = position()
    if (reset) {
      cursor = 0
      currentCaptionId = null
    } else if (old) {
      cursor = at
      currentCaptionId = old.captionId == null ? captionAtTime(captionsFor(old), cursor) : old.captionId
    }
    session = null
    if (old) {
      old.aborted = true
      clearInterval(old.timer)
      old.abort.abort()
      cleanupPart(old.part)
      if (old.next) void old.next.then(part => cleanupPart(part))
    }
    if (!silent) update()
  }
  function fail(s, error) {
    if (session !== s) return
    stop()
    failed(error.message || error.name)
  }
  async function loadMedia(s, from) {
    const end = Math.min(from + 30, s.until)
    const path = `/meetings/${encodeURIComponent(s.id)}/clip?t0=${from}&t1=${end}&exact=1`
    const init = { signal: s.abort.signal, cache: 'no-store' }
    let response = await request(path + (s.source ? `&source=${s.source}` : ''), init)
    if (response.status === 404 && s.source) response = await request(path, init)
    if (session !== s) return null
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const blob = typeof response.blob === 'function' ? await response.blob() : new Blob([await response.arrayBuffer()])
    if (session !== s) return null
    if (!blob || blob.size <= 44) {
      if (from > s.start) return null
      throw new Error('empty')
    }
    const url = URL.createObjectURL(blob)
    const audio = makeMedia()
    audio.preload = 'auto'
    applyRate(audio, rate)
    await new Promise((resolve, reject) => {
      let settled = false
      const finish = error => {
        if (settled) return
        settled = true
        audio.onloadedmetadata = null
        audio.onerror = null
        if (error) reject(error)
        else resolve()
      }
      audio.onloadedmetadata = () => finish()
      audio.onerror = () => finish(new Error('audio error'))
      audio.src = url
      try {
        if (typeof audio.load === 'function') audio.load()
      } catch {}
      if (Number(audio.readyState) >= 1) finish()
    })
    if (session !== s) {
      cleanupPart({ audio, url })
      return null
    }
    const duration = Number(audio.duration)
    const actualEnd = Number.isFinite(duration) && duration > 0 ? Math.min(end, from + duration) : end
    return { audio, url, from, end: actualEnd }
  }
  async function playMediaPart(s, part) {
    if (session !== s) return
    if (!part) return stop()
    s.part = part
    s.audio = part.audio
    s.from = part.from
    s.end = part.end
    s.offset = part.from
    s.playing = true
    applyRate(part.audio, rate)
    const next =
      part.end < s.until && part.end - part.from >= 29.9 ? loadMedia(s, part.end).catch(error => ({ error })) : null
    s.next = next
    part.audio.onended = async () => {
      if (session !== s) return
      cleanupPart(part)
      // Keep the cursor on the boundary while the next blob is prepared, not at
      // the removed element's reset currentTime.
      s.audio = null
      s.playing = false
      s.offset = part.end
      try {
        const ready = await next
        if (ready?.error) throw ready.error
        if (session !== s) {
          cleanupPart(ready)
          return
        }
        await playMediaPart(s, ready)
      } catch (error) {
        fail(s, error)
      }
    }
    try {
      await part.audio.play()
    } catch (error) {
      if (session === s) fail(s, error)
      return
    }
    if (session !== s) return
    s.shownId = captionAt(s, position())
    update()
  }
  async function begin(id, caption, captions, startAt, continuing = false) {
    if (!id) return failed('missing')
    stop(true, true)
    const s = {
      id,
      captionId: caption?.id ?? null,
      follow: continuing,
      captions,
      start: startAt,
      offset: startAt,
      from: startAt,
      end: startAt,
      // A single sentence preview reads the speaker's own track; continuous playback
      // follows the meeting across both tracks, so it uses the mixed recording.
      source: caption && !continuing ? sourceOfCaption(caption) : null,
      until: caption && !continuing ? caption.t1 + 0.5 : Infinity,
      abort: new AbortController(),
      playing: false,
    }
    session = s
    update()
    s.shownId = captionAt(s, startAt)
    s.timer = setInterval(() => {
      if (session !== s) return
      const current = captionAt(s, position())
      if (current !== s.shownId) {
        s.shownId = current
        update()
      }
    }, 250)
    try {
      const part = await loadMedia(s, startAt)
      if (session !== s) {
        cleanupPart(part)
        return
      }
      await playMediaPart(s, part)
    } catch (error) {
      fail(s, error)
    }
  }
  async function start(id, caption, captions = [], options = {}) {
    if (session && (!caption || session.captionId === caption.id) && !options.restart) return stop(Boolean(caption))
    return begin(id, caption, captions, caption ? Math.max(0, caption.t0 - 0.5) : cursor, options.continuing === true)
  }
  async function seek(id, seconds, captions = []) {
    const value = Number(seconds)
    const target = Number.isFinite(value) ? Math.max(0, value) : 0
    if (session) return begin(id, null, captions, target)
    cursor = target
    currentCaptionId = captionAtTime(captions.length ? captions : (getCaptions && getCaptions()) || [], target)
    update()
  }
  function setRate(next) {
    if (!PLAYBACK_RATES.includes(next) || next === rate) return
    rate = next
    applyRate(session?.audio, rate)
    update()
  }
  function cycleRate() {
    setRate(PLAYBACK_RATES[(PLAYBACK_RATES.indexOf(rate) + 1) % PLAYBACK_RATES.length])
  }
  return { start, stop, seek, setRate, cycleRate, position }
}

/**
 * In a browser use native media so rate changes preserve pitch. Node tests can
 * select the buffered path (default there) or inject a media factory.
 */
export function createPlayback(
  request,
  notify,
  failed,
  makeContext = () => new AudioContext(),
  getCaptions = null,
  makeMedia = null,
) {
  const browserMedia =
    typeof Audio === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? () => new Audio()
      : null
  const media = makeMedia || browserMedia
  return media
    ? createMediaPlayback(request, notify, failed, media, getCaptions)
    : createBufferedPlayback(request, notify, failed, makeContext, getCaptions)
}
