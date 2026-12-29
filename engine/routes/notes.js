/**
 * Notes and questions during a meeting: the page writes them, the host answers
 * questions with the model. The engine owns storage and the small queue.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readJsonBody, sendJson } from '../http.js'
import { cleanQuestion, questionId, readNotes, readQa, writeNotes, writeQa } from '../lib/notes-qa.js'

/** Images pasted into notes live in `notes-assets/` beside `notes.md`. */
export const NOTES_ASSETS = 'notes-assets'
const IMAGE_EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
/** Base64 inflates an image by about a third, so the JSON body cap must cover the encoded form. */
const MAX_IMAGE_BODY_BYTES = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 64 * 1024
const ASSET_NAME = /^notes-assets\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,79})\.(png|jpg|jpeg|webp|gif)$/

/** The meeting a request means: an explicit id, or the current one. */
const dirFor = (ctx, id) => {
  const key = id == null ? '' : String(id).trim()
  return key ? ctx.store.meetingDir(key) : ctx.state.dir
}

const keepCurrent = (ctx, dir) => {
  if (dir && dir === ctx.state.dir) {
    ctx.state.notes = readNotes(dir)
    ctx.state.qa = readQa(dir)
  }
}

export const noteRoutes = [
  {
    method: 'GET',
    pattern: '/notes',
    handler: (ctx, req, res, params, url) => {
      const dir = dirFor(ctx, url?.searchParams.get('id'))
      return sendJson(req, res, 200, { notes: readNotes(dir) })
    },
  },
  {
    method: 'POST',
    pattern: '/notes',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const dir = dirFor(ctx, payload.id)
        if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
        const text = typeof payload.text === 'string' ? payload.text : ''
        writeNotes(dir, text)
        keepCurrent(ctx, dir)
        ctx.broadcast({ type: 'notes', id: ctx.store.idOf(dir), notes: text })
        return sendJson(req, res, 200, { ok: true })
      })
    },
  },
  {
    method: 'GET',
    pattern: '/qa',
    handler: (ctx, req, res, params, url) => {
      const dir = dirFor(ctx, url?.searchParams.get('id'))
      return sendJson(req, res, 200, { items: readQa(dir) })
    },
  },
  {
    // A question from the page. It stays pending until the host stores an answer.
    method: 'POST',
    pattern: '/ask',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const dir = dirFor(ctx, payload.id)
        if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
        const question = cleanQuestion(payload.question)
        if (!question) return sendJson(req, res, 400, { error: 'empty-question' })
        const items = readQa(dir)
        // The host answers one at a time; a short queue is enough for a person typing.
        if (items.filter(item => item.pending).length >= 3) return sendJson(req, res, 409, { error: 'busy' })
        const item = { qid: questionId(), q: question, at: Date.now(), pending: true }
        items.push(item)
        writeQa(dir, items)
        keepCurrent(ctx, dir)
        ctx.broadcast({ type: 'qa', id: ctx.store.idOf(dir), items })
        return sendJson(req, res, 200, { ok: true, item })
      })
    },
  },
  {
    // An image pasted into the notes: base64 data, stored beside notes.md. The
    // answer names it the way the note text references it: `notes-assets/<file>`.
    method: 'POST',
    pattern: '/notes/image',
    handler: (ctx, req, res) => {
      readJsonBody(
        req,
        res,
        payload => {
          const dir = dirFor(ctx, payload.id)
          if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
          const extension = IMAGE_EXTENSIONS[String(payload.mime ?? '').toLowerCase()]
          if (!extension) return sendJson(req, res, 400, { error: 'unsupported-image' })
          const raw = String(payload.data ?? '').replace(/^data:[^;]+;base64,/, '')
          let bytes
          try {
            bytes = Buffer.from(raw, 'base64')
          } catch {
            bytes = null
          }
          if (!bytes || bytes.length === 0) return sendJson(req, res, 400, { error: 'empty-image' })
          if (bytes.length > MAX_IMAGE_BYTES) return sendJson(req, res, 413, { error: 'image-too-large' })
          const folder = join(dir, NOTES_ASSETS)
          mkdirSync(folder, { recursive: true })
          const file = `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e8).toString(36)}.${extension}`
          writeFileSync(join(folder, file), bytes)
          return sendJson(req, res, 200, { ok: true, name: `${NOTES_ASSETS}/${file}` })
        },
        MAX_IMAGE_BODY_BYTES,
      )
    },
  },
  {
    // Serve one pasted image. Like the audio clips, an <img> cannot send a bearer
    // header, so the page passes its capability as `?token=`; the server checks it.
    method: 'GET',
    pattern: '/notes/image',
    handler: (ctx, req, res, params, url) => {
      const name = String(url?.searchParams.get('name') ?? '')
      const match = ASSET_NAME.exec(name)
      if (!match) return sendJson(req, res, 404, { error: 'no-such-image' })
      const dir = dirFor(ctx, url.searchParams.get('meeting'))
      if (!dir) return sendJson(req, res, 404, { error: 'no-such-image' })
      let bytes
      try {
        bytes = readFileSync(join(dir, NOTES_ASSETS, `${match[1]}.${match[2]}`))
      } catch {
        return sendJson(req, res, 404, { error: 'no-such-image' })
      }
      res.writeHead(200, {
        'content-type': IMAGE_TYPES[match[2]],
        'content-length': bytes.length,
        'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff',
      })
      return res.end(bytes)
    },
  },
  {
    // The host's work list: every pending question, with the meeting it belongs to.
    method: 'GET',
    pattern: '/qa/pending',
    handler: (ctx, req, res) => {
      const dirs = new Set()
      if (ctx.state.dir) dirs.add(ctx.state.dir)
      for (const id of ctx.store.listIds()) {
        const dir = ctx.store.meetingDir(id)
        if (dir) dirs.add(dir)
      }
      const items = []
      for (const dir of dirs) {
        const meetingId = ctx.store.idOf(dir)
        if (!meetingId) continue
        for (const item of readQa(dir)) {
          if (item.pending) items.push({ meetingId, qid: item.qid, q: item.q, at: item.at ?? 0 })
        }
      }
      return sendJson(req, res, 200, { items })
    },
  },
  {
    // The host's answer for one question: the text, or why the model could not answer.
    method: 'POST',
    pattern: '/qa/answer',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, payload => {
        const dir = dirFor(ctx, payload.meetingId ?? payload.id)
        if (!dir) return sendJson(req, res, 404, { error: 'no-such-meeting' })
        const qid = String(payload.qid ?? '')
        const items = readQa(dir)
        const item = items.find(entry => entry.qid === qid)
        if (!item) return sendJson(req, res, 404, { error: 'no-such-question' })
        item.pending = false
        item.answeredAt = Date.now()
        if (payload.error) item.error = String(payload.error)
        else item.a = String(payload.answer ?? '')
        writeQa(dir, items)
        keepCurrent(ctx, dir)
        ctx.broadcast({ type: 'qa', id: ctx.store.idOf(dir), items })
        return sendJson(req, res, 200, { ok: true })
      })
    },
  },
]
