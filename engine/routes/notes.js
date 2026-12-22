/**
 * Notes and questions during a meeting: the page writes them, the host answers
 * questions with the model. The engine owns storage and the small queue.
 */
import { readJsonBody, sendJson } from '../http.js'
import { cleanQuestion, questionId, readNotes, readQa, writeNotes, writeQa } from '../lib/notes-qa.js'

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
