/**
 * Names what was recorded.
 *
 * Once a meeting has stopped and its dialogue exists, the model reads it and
 * proposes a title, a project and a few tags. The result is written as ordinary
 * user metadata through the engine, so the reader can edit it like anything
 * typed by hand, and a title the user already typed is never replaced. A
 * meeting gets a few attempts; one that keeps failing is left unclassified
 * rather than retried forever.
 */
import { scaled } from './clock.js'

const TICK_MS = 5000
const MAX_ATTEMPTS = 3
/** How much of the dialogue the model sees: the opening turns name a meeting. */
const MAX_TURNS = 80
const MAX_CHARS = 8000

const labelOf = turn =>
  turn.name ||
  (turn.source === 'remote'
    ? '对方'
    : turn.source === 'mic'
      ? '我'
      : turn.speaker
        ? `发言人 ${turn.speaker}`
        : '发言人')

/** The dialogue as the model reads it, with the known projects to prefer. */
export function classifyPrompt(dialogue, projects, language = 'zh') {
  const known = projects.length > 0 ? projects.join('、') : '（暂无）'
  const instructions = {
    zh: '你是一个会议归档助手。下面是一场会议的对话记录。请只输出一个 JSON 对象，不要解释：{"title": "简短标题，不超过 20 个字，概括会议主题", "project": "所属项目，不超过 12 个字；若下方已有项目中有合适的，必须从中选一个", "tags": ["最多 3 个标签，每个不超过 8 个字"]}',
    en: 'You file meeting notes. Below is a meeting dialogue. Reply with one JSON object only: {"title": "a short title, at most 8 words", "project": "a project, at most 4 words; if one of the known projects fits, use it exactly", "tags": ["at most 3 tags, each a few words"]}',
    ja: 'あなたは会議のアーカイブ担当です。以下は会議の対話記録です。JSON オブジェクトのみを出力してください：{"title": "20 文字以内の短いタイトル", "project": "12 文字以内のプロジェクト名。既知のプロジェクトに該当があれば必ずそれを使う", "tags": ["最大 3 個、各 8 文字以内のタグ"]}',
  }
  return `${instructions[language] ?? instructions.zh}\n已知项目 / Known projects：${known}\n\n对话记录 / Dialogue：\n${dialogue}`
}

/** Keep only what the engine accepts, bounded like its own normaliser. */
export function classifyPatch(meeting, answer) {
  const patch = { id: meeting.id, classified: true }
  if (!meeting.info || !meeting.info.title) {
    if (typeof answer.title === 'string' && answer.title.trim()) patch.title = answer.title.trim().slice(0, 60)
  }
  if (!(meeting.info && meeting.info.project) && typeof answer.project === 'string' && answer.project.trim()) {
    patch.project = answer.project.trim().slice(0, 40)
  }
  if (Array.isArray(answer.tags)) {
    patch.tags = answer.tags
      .filter(tag => typeof tag === 'string' && tag.trim())
      .map(tag => tag.trim().slice(0, 20))
      .slice(0, 4)
  }
  return patch
}

/**
 * @param {{client: {status: Function, getJson: Function, api: Function}, llm: {askJson: Function},
 *          lifecycle: {disposed: boolean}, log: Function}} deps
 */
export function createClassifier({ client, llm, lifecycle, log }) {
  const attempts = new Map()
  let busy = false
  let timer = null

  const classifyOne = async meeting => {
    const detail = await client.getJson(`/meetings/${encodeURIComponent(meeting.id)}`)
    const dialogue = (detail.turns ?? [])
      .slice(0, MAX_TURNS)
      .map(turn => `${labelOf(turn)}：${turn.text}`)
      .join('\n')
      .slice(0, MAX_CHARS)
      .trim()
    if (!dialogue) throw new Error('no dialogue yet')
    const [settings, search] = await Promise.all([client.getJson('/settings'), client.getJson('/meetings/search?q=')])
    const answer = await llm.askJson(
      classifyPrompt(dialogue, search.facets?.projects ?? [], settings.minutesLanguage || 'zh'),
      settings.minutesModel || 'auto',
      {
        effort: 'low',
        timeoutMs: 90000,
        label: 'classify',
      },
    )
    if (!answer || typeof answer !== 'object') throw new Error('no parsable reply')
    await client.api('/meetings/info', classifyPatch(meeting, answer))
    log(
      `classified ${meeting.id}: ${answer.title ?? '(kept title)'} / ${answer.project ?? '-'} / ${(answer.tags ?? []).join(', ')}`,
    )
  }

  const tick = async () => {
    if (busy || lifecycle.disposed) return
    busy = true
    try {
      const settings = await client.getJson('/settings')
      if (settings.autoClassify === false) return
      // Let the pipeline settle: no classification while audio streams or a job writes.
      const state = await client.status()
      if (state.status === 'recording' || state.diarizing || state.refining || state.recutting) return
      const { meetings } = await client.getJson('/meetings')
      const candidates = meetings
        .filter(meeting => meeting.captions > 0 && !(meeting.info && meeting.info.classified))
        .filter(meeting => (attempts.get(meeting.id) ?? 0) < MAX_ATTEMPTS)
        .slice(0, 3)
      for (const meeting of candidates) {
        if (lifecycle.disposed) return
        try {
          await classifyOne(meeting)
          attempts.delete(meeting.id)
        } catch (error) {
          attempts.set(meeting.id, (attempts.get(meeting.id) ?? 0) + 1)
          log(`classify ${meeting.id} failed (${attempts.get(meeting.id)}/${MAX_ATTEMPTS}): ${error.message}`)
        }
      }
    } catch {
      // The engine is away or busy; the next tick looks again.
    } finally {
      busy = false
    }
  }

  const start = () => {
    const loop = async () => {
      if (lifecycle.disposed) return
      await tick()
      if (lifecycle.disposed) return
      timer = setTimeout(loop, scaled(TICK_MS))
      if (typeof timer.unref === 'function') timer.unref()
    }
    timer = setTimeout(loop, scaled(TICK_MS))
    if (typeof timer.unref === 'function') timer.unref()
  }

  const stop = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }

  return { start, stop }
}
