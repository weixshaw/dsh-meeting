/**
 * "Ask AI" during a meeting: the page queues a question in the engine, this
 * loop reads the pending questions, asks the model with the transcript as
 * context, and stores the answer back. Questions can arrive while recording.
 */
import { speakerOrdinals } from '../lib/speaker-labels.js'
import { formatCaption } from './minutes.js'
import { scaled } from './clock.js'

export const QA_TIMEOUT_MS = Math.max(15000, Number(process.env.DSH_MEETING_QA_TIMEOUT_MS) || 120000)

/**
 * The prompt for one question. The transcript lines carry caption ids so an
 * answer can point at the passage it came from.
 */
export const askPrompt = ({ question, captions, notes }) => {
  const ordinals = speakerOrdinals(captions)
  const lines = captions.map(caption => formatCaption(caption, ordinals)).join('\n')
  // Pasted-image markdown is not words; keep the text of the notes for the model.
  const notesText = String(notes ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .trim()
  return [
    "You answer the user's question about the meeting they are in right now.",
    'Use ONLY the transcript below as evidence about what was said. If it does not cover the question, say so plainly and say what is missing; do not invent facts, numbers or names.',
    'Answer in the language of the question, briefly (at most about 150 words). When you rely on a passage, mention its caption id in square brackets, e.g. [s0012].',
    '',
    ...(notesText ? ['Notes the user has written so far:', notesText, ''] : []),
    'Transcript:',
    lines || '(no transcript yet)',
    '',
    `Question: ${question}`,
  ].join('\n')
}

export function createQuestionAnswering({ client, llm, lifecycle, log, logThrottled }) {
  let timer = null
  let busy = false

  const answer = async item => {
    const settings = await client.getJson('/settings')
    const detail = await client.getJson(`/meetings/${encodeURIComponent(item.meetingId)}`).catch(() => null)
    const captions = Array.isArray(detail?.captions) ? detail.captions : []
    const prompt = askPrompt({ question: item.q, captions, notes: detail?.notes })
    const reply = await llm.streamText(prompt, settings.minutesModel, {
      effort: settings.minutesEffort,
      timeoutMs: QA_TIMEOUT_MS,
      label: 'ask',
    })
    const text = typeof reply === 'string' ? reply.trim() : ''
    await client.api('/qa/answer', {
      meetingId: item.meetingId,
      qid: item.qid,
      ...(text ? { answer: text } : { error: 'the model returned nothing' }),
    })
  }

  const answerTick = async () => {
    if (lifecycle.disposed || busy) return
    busy = true
    try {
      const pending = await client.getJson('/qa/pending')
      const items = Array.isArray(pending.items) ? pending.items : []
      for (const item of items) {
        if (lifecycle.disposed) return
        try {
          await answer(item)
        } catch (error) {
          try {
            await client.api('/qa/answer', {
              meetingId: item.meetingId,
              qid: item.qid,
              error: String(error && error.message ? error.message : error),
            })
          } catch {}
        }
      }
    } catch (error) {
      logThrottled('qa-tick', `question tick failed: ${error.message}`)
    } finally {
      busy = false
    }
  }

  const start = () => {
    timer = setInterval(() => {
      void answerTick()
    }, scaled(2000))
  }

  const stop = () => {
    if (timer) clearInterval(timer)
    timer = null
  }

  if (log) log('question answering loop ready')
  return { start, stop, answerTick }
}
