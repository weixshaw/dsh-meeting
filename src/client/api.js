/** The browser's HTTP boundary to the loopback engine. */
import { DEFAULT_ENGINE_PORT, ENGINE_HOST } from '../../lib/contracts.js'
import { searchParams } from './metadata.js'

const TOKEN_PATH = '/dsh-meeting/token'

/**
 * The file name a `Content-Disposition` header carries, preferring the UTF-8
 * `filename*` form over the ASCII `filename`. Empty when neither is present.
 *
 * @param {string} header
 */
export function filenameFromDisposition(header) {
  const text = String(header ?? '')
  const utf8 = /filename\*\s*=\s*(?:UTF-8|iso-8859-1)?'[^']*'([^;]+)/i.exec(text)
  if (utf8) {
    try {
      const name = decodeURIComponent(utf8[1].trim())
      if (name) return name
    } catch {}
  }
  const plain = /filename\s*=\s*"([^"]*)"/i.exec(text) || /filename\s*=\s*([^;]+)/i.exec(text)
  return plain ? plain[1].trim() : ''
}

/**
 * Build the request helpers for one engine origin.
 *
 * The capability is obtained lazily from the DSH page's same-origin host route,
 * so it works on the first boot (before any index transform could apply) and
 * after a plugin reload rotates it. An explicit `token` skips that route (unit
 * tests use it). A rejected request refreshes the capability once and is then
 * retried, so a rotated token does not leave the page permanently offline.
 *
 * The read helper returns null on refusal or transport failure by design: callers
 * treat both as "not available". Mutating calls return a status record so a
 * notice can explain a refusal. The fetch implementation is injectable for tests.
 *
 * @param {{port?: number, token?: string, fetchImpl?: typeof fetch, tokenPath?: string}} [options]
 */
export function createEngineApi({ port = DEFAULT_ENGINE_PORT, token = '', fetchImpl, tokenPath = TOKEN_PATH } = {}) {
  const baseUrl = `http://${ENGINE_HOST}:${port}`
  const request = fetchImpl ?? ((...args) => globalThis.fetch(...args))
  let capability = typeof token === 'string' ? token : ''
  let tokenPending = null

  /** Read the host-issued capability once; a transient failure is retried later. */
  const getToken = async (force = false) => {
    if (!force && capability) return capability
    if (tokenPending) return tokenPending
    tokenPending = (async () => {
      try {
        const response = await request(tokenPath, { cache: 'no-store', credentials: 'same-origin' })
        if (!response.ok) return ''
        const payload = await response.json()
        const next = typeof payload?.token === 'string' ? payload.token : ''
        if (next) capability = next
        return next
      } catch {
        return ''
      }
    })()
    try {
      return await tokenPending
    } finally {
      tokenPending = null
    }
  }

  /**
   * One authenticated request. The bearer stays out of URLs; only native WebSocket
   * and media-element clients, which cannot set request headers, use a query token.
   */
  const engineRequest = async (path, init = {}, retried = false) => {
    const auth = await getToken()
    const response = await request(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...(auth ? { authorization: `Bearer ${auth}` } : {}),
        ...(init.headers ?? {}),
      },
    })
    if (response.status !== 401 || retried) return response
    capability = ''
    if (!(await getToken(true))) return response
    return engineRequest(path, init, true)
  }

  /** GET a JSON resource; null when the engine refuses or does not answer. */
  const getJson = async path => {
    try {
      const response = await engineRequest(path, { cache: 'no-store' })
      if (!response.ok) return null
      return await response.json()
    } catch {
      return null
    }
  }

  /** Send a JSON body with any method; the parsed answer, or the transport error as a refusal. */
  const sendJson = async (method, path, body) => {
    try {
      const response = await engineRequest(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body === undefined ? {} : body),
      })
      const payload = await response.json().catch(() => ({}))
      return { ok: response.ok, status: response.status, data: payload }
    } catch (error) {
      return { ok: false, status: 0, data: { error: String((error && error.message) || error) } }
    }
  }

  /** POST a JSON body; the parsed answer, or null on a transport/non-2xx failure. */
  const postAction = async (path, body) => {
    const result = await sendJson('POST', path, body)
    return result.ok ? result.data : null
  }

  /** POST that also reports the refusal, so a notice can say why it failed. */
  const postJson = (path, body) => sendJson('POST', path, body)

  /** PATCH that reports the refusal, for the meeting metadata editor. */
  const patchJson = (path, body) => sendJson('PATCH', path, body)

  /** POST with no body: the recording control routes read the query only. */
  const postControl = async path => {
    try {
      const response = await engineRequest(path, { method: 'POST' })
      const payload = await response.json().catch(() => ({}))
      return { ok: response.ok, status: response.status, data: payload }
    } catch (error) {
      return { ok: false, status: 0, data: { error: String((error && error.message) || error) } }
    }
  }

  /**
   * Fetch a file with the bearer header and hand it to the browser as a
   * download. The token never reaches a URL; the name comes from
   * `Content-Disposition` when the engine sends one, else `fallbackName`.
   */
  const download = async (path, fallbackName = 'download') => {
    try {
      const response = await engineRequest(path, { cache: 'no-store' })
      if (!response.ok) {
        let detail = `HTTP ${response.status}`
        try {
          detail = (await response.json()).error || detail
        } catch {}
        return { ok: false, error: detail }
      }
      const blob = await response.blob()
      const disposition = typeof response.headers?.get === 'function' ? response.headers.get('content-disposition') : ''
      const filename = filenameFromDisposition(disposition) || fallbackName
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      anchor.rel = 'noopener'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      return { ok: true, filename }
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) }
    }
  }

  /** `GET /meetings/search` with the library filters; null when the engine does not answer. */
  const searchMeetings = filter => getJson(`/meetings/search?${searchParams(filter)}`)

  /** `PATCH /meetings/info` with the meeting id and the fields that changed. */
  const patchMeetingInfo = ({ id, ...patch }) => patchJson('/meetings/info', { id, ...patch })

  /** `POST /recognition/test`; the engine answers HTTP 200 with `ok: false` for a failed probe. */
  const testRecognition = body => postJson('/recognition/test', body)

  /** `GET /meetings/export?id&format` as a browser download. */
  const exportMeeting = (id, format) =>
    download(
      `/meetings/export?id=${encodeURIComponent(id)}&format=${encodeURIComponent(format)}`,
      `${String(id).replace(/[\\/]/g, '-')}.${format}`,
    )

  return {
    baseUrl,
    getJson,
    postAction,
    postJson,
    patchJson,
    postControl,
    download,
    searchMeetings,
    patchMeetingInfo,
    testRecognition,
    exportMeeting,
    request: engineRequest,
    getToken,
  }
}
