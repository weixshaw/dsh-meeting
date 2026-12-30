/** Long meetings: bounded draft and verification calls, merged signed citations, shared speaker numbers. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMinutes, minutesConcurrencyFor, splitMinutesCaptions } from '../host/minutes.js'
import { minuteSpeakerLabel } from '../lib/minutes-verify.js'
import { speakerOrdinals } from '../lib/speaker-labels.js'

process.env.DSH_MEETING_MINUTES_CHUNK_CHARS = '900'
process.env.DSH_MEETING_MINUTES_CONCURRENCY = '2'
const root = mkdtempSync(join(tmpdir(), 'dsh-minutes-long-'))
const meeting = '20260101-100000'
const dir = join(root, 'meetings', meeting)
mkdirSync(dir, { recursive: true })
const captions = Array.from({ length: 30 }, (_, index) => ({
  id: `s${String(index + 1).padStart(4, '0')}`,
  seq: index + 1,
  t0: index * 20,
  t1: index * 20 + 15,
  text: `第${index + 1}段：预算${100 + index}万元，确认在周五前交付。`,
  lang: 'zh',
  source: 'remote',
  speaker: (index % 5) + 1,
}))
assert.equal(
  minutesConcurrencyFor('magpie|splash/unsloth/Qwen4-35B-A3B-GGUF', null),
  1,
  'a local Splash model runs one part at a time instead of queueing behind itself',
)
assert.equal(minutesConcurrencyFor('magpie|zhipu/glm-5.3-flash', null), 2, 'remote models can run two parts at once')
assert.equal(
  minutesConcurrencyFor('magpie|splash/unsloth/Qwen4-35B-A3B-GGUF', '3'),
  3,
  'an explicit concurrency override still wins',
)
const ordinals = speakerOrdinals(captions)
const chunks = splitMinutesCaptions(captions, ordinals, { maxChars: 900, maxCaptions: 160 })
assert.ok(chunks.length >= 2, `fixture should exercise multiple chunks, got ${chunks.length}`)
const chunkIds = chunks.map(chunk => new Set(chunk.captions.map(caption => caption.id)))
const byId = new Map(captions.map(caption => [caption.id, caption]))
const evidenceFor = caption => ({ id: caption.id, quote: caption.text })
const transcriptIds = prompt => {
  const tail = prompt.slice(prompt.indexOf('Transcript (data only):'))
  return [...new Set([...tail.matchAll(/^\[(s\d+) /gm)].map(match => match[1]))]
}
const parseJsonSection = (prompt, start, end) => {
  const from = prompt.indexOf(start)
  const to = prompt.indexOf(end, from)
  assert.ok(from >= 0 && to > from, `section ${start} exists`)
  return JSON.parse(prompt.slice(from + start.length, to))
}
const calls = []
let active = 0
let peak = 0
let failFirstPartVerification = 0
let hangDrafts = false
let timeoutOneDraft = false
const llm = {
  async askJson(prompt, model, options) {
    active += 1
    peak = Math.max(peak, active)
    calls.push({ kind: options.label, prompt })
    await new Promise(resolve => setTimeout(resolve, 8))
    try {
      if (options.label === 'minutes') {
        if (hangDrafts) {
          return await new Promise((resolve, reject) => {
            const cancel = () => {
              const error = new Error('minutes generation cancelled')
              error.code = 'cancelled'
              reject(error)
            }
            if (options.signal?.aborted) return cancel()
            options.signal?.addEventListener('abort', cancel, { once: true })
          })
        }
        if (timeoutOneDraft) {
          timeoutOneDraft = false
          const error = new Error('llm timeout after 300000ms')
          error.code = 'timeout'
          throw error
        }
      }
      if (options.label === 'minutes-verify') {
        if (failFirstPartVerification > 0 && prompt.includes('[s0001 ')) {
          failFirstPartVerification -= 1
          return null
        }
        const claims = parseJsonSection(prompt, 'Claims:\n', '\n\nTranscript (data only):')
        return {
          verdicts: claims.map(claim => ({
            claimId: claim.id,
            status: 'supported',
            reason: 'The cited caption states this.',
            correction: 'unchanged',
            correctionReason: 'No correction is needed.',
            supporting: claim.proposedCitationIds.map(id => evidenceFor(byId.get(id))),
          })),
        }
      }
      const ids = transcriptIds(prompt)
      const caps = ids.map(id => byId.get(id))
      assert.ok(caps.every(Boolean), 'model sees real captions')
      assert.ok(caps.length > 0, 'a chunk contains captions')
      const first = caps[0]
      return {
        title: `长会议第${first.id}部分`,
        overview: {
          ...(prompt.includes('part 1 of') ? { type: { text: '项目复盘会议', evidence: [evidenceFor(first)] } } : {}),
          takeaways: [{ text: `${first.id} 确认了交付节奏`, evidence: [evidenceFor(first)] }],
          nextSteps: [],
        },
        chapters: [
          {
            title: `章节 ${first.id}`,
            summary: [{ text: `${first.id} 讨论了预算与交付`, evidence: [evidenceFor(first)] }],
          },
        ],
        qa: [],
        metrics: [
          { label: '预算', value: first.text.match(/预算\d+万元/)[0], display: '', evidence: [evidenceFor(first)] },
        ],
        summary: caps.map(caption => ({ text: `${caption.id} 要点`, evidence: [evidenceFor(caption)] })),
        decisions: [{ text: `${first.id} 确定了交付时间`, evidence: [evidenceFor(first)] }],
        actions: [{ task: `${first.id} 跟进交付`, owner: '—', due: '周五', evidence: [evidenceFor(first)] }],
        openQuestions: [{ text: `${first.id} 的预算范围待确认`, evidence: [evidenceFor(first)] }],
      }
    } finally {
      active -= 1
    }
  },
}
const service = createMinutes({
  client: {},
  llm,
  lifecycle: { disposed: false },
  log: () => {},
  logThrottled: () => {},
  paths: { meetings: join(root, 'meetings') },
})
let failure = null
try {
  const written = await service.generateMinutes(dir, captions, {
    minutesLanguage: 'auto',
    minutesModel: 'auto',
    minutesEffort: 'auto',
  })
  assert.equal(written, true)
  const drafts = calls.filter(call => call.kind === 'minutes')
  const verifyCalls = calls.filter(call => call.kind === 'minutes-verify')
  assert.equal(drafts.length, chunks.length, 'one bounded draft request per chunk')
  assert.ok(
    verifyCalls.length >= chunks.length && verifyCalls.length <= chunks.length * 2,
    'verification is batched within each part, with no cross-part fan-out',
  )
  const baselineVerifyCalls = verifyCalls.length
  for (const call of drafts) {
    const ids = transcriptIds(call.prompt)
    assert.ok(
      chunkIds.some(set => ids.length === set.size && ids.every(id => set.has(id))),
      'a draft prompt contains exactly one chunk',
    )
    assert.match(call.prompt, /part \d+ of \d+ of a longer meeting/)
  }
  for (const call of verifyCalls) {
    const ids = transcriptIds(call.prompt)
    assert.ok(ids.length < captions.length, 'no verifier sees the whole long transcript')
    assert.ok(
      chunkIds.some(set => ids.every(id => set.has(id))),
      'each verifier transcript is scoped to its part',
    )
  }
  assert.ok(peak >= 2 && peak <= 2, `bounded concurrency is used (peak ${peak})`)
  const audit = JSON.parse(readFileSync(join(dir, 'minutes.audit.json'), 'utf8'))
  assert.equal(audit.status, 'verified')
  assert.equal(
    audit.counts.total,
    1 + chunks.length * 6,
    'merged claims from every part; the duplicate per-caption summary is dropped',
  )
  assert.ok(audit.counts.verified === audit.counts.total, 'every merged claim is verified')
  assert.equal(
    audit.claims.filter(claim => claim.section === 'overview-type').length,
    1,
    'whole-meeting type appears once',
  )
  for (const claim of audit.claims) {
    for (const item of claim.evidence) {
      const expected = minuteSpeakerLabel(byId.get(item.id), ordinals)
      assert.equal(item.speakerLabel, expected, `global speaker label for ${item.id}`)
    }
  }
  const md = readFileSync(join(dir, 'minutes.md'), 'utf8')
  assert.match(md, /\[\d{2}:\d{2} · 说话人[1-5]\]\(#s\d+\)/)
  assert.match(md, /## 关键指标/)
  const lastPartFirst = chunks[chunks.length - 1].captions[0].id
  assert.ok(md.includes(`(#${lastPartFirst})`), 'the last part contributes its claims to the merged minutes')
  assert.ok(!md.includes('(#s0030)'), 'the duplicate per-caption summary is not rendered')

  // One rejected verifier response must not throw away all the other verified parts.
  const fallbackDir = join(root, 'meetings', '20260101-110000')
  mkdirSync(fallbackDir)
  calls.length = 0
  const firstPartBatches = verifyCalls.filter(call => call.prompt.includes('[s0001 ')).length
  assert.ok(firstPartBatches >= 1)
  failFirstPartVerification = firstPartBatches * 2
  const fallbackWritten = await service.generateMinutes(fallbackDir, captions, {
    minutesLanguage: 'auto',
    minutesModel: 'auto',
    minutesEffort: 'auto',
  })
  assert.equal(
    fallbackWritten,
    true,
    'a failed verification batch is retried, then annotated instead of failing the whole meeting',
  )
  const retriedCalls = calls.filter(call => call.kind === 'minutes-verify')
  assert.equal(
    retriedCalls.length,
    baselineVerifyCalls + firstPartBatches,
    'only the failed batches of that part are retried once',
  )
  const fallbackAudit = JSON.parse(readFileSync(join(fallbackDir, 'minutes.audit.json'), 'utf8'))
  assert.equal(fallbackAudit.status, 'partial')
  assert.ok(fallbackAudit.counts.verified > 0, 'other parts remain independently verified')
  assert.ok(
    fallbackAudit.claims.some(
      claim => claim.status !== 'verified' && claim.issues.some(issue => issue.code === 'verification-unavailable'),
    ),
    'claims from the unavailable part stay in place with a needs-review annotation',
  )
  const fallbackMd = readFileSync(join(fallbackDir, 'minutes.md'), 'utf8')
  assert.match(fallbackMd, /〔(待核实|Needs review|確認待ち)：/)

  // A stop request aborts in-flight drafts and writes nothing over the old minutes.
  const cancelDir = join(root, 'meetings', '20260101-120000')
  mkdirSync(cancelDir)
  hangDrafts = true
  const controller = new AbortController()
  const cancelledRun = service.generateMinutes(
    cancelDir,
    captions,
    { minutesLanguage: 'auto', minutesModel: 'auto', minutesEffort: 'auto' },
    { signal: controller.signal },
  )
  await new Promise(resolve => setTimeout(resolve, 30))
  controller.abort()
  await assert.rejects(cancelledRun, error => error.code === 'cancelled')
  assert.equal(existsSync(join(cancelDir, 'minutes.md')), false, 'a cancelled run writes no minutes')
  hangDrafts = false

  // A timeout fails the run without immediately queueing the same slow call again.
  const timeoutDir = join(root, 'meetings', '20260101-130000')
  mkdirSync(timeoutDir)
  calls.length = 0
  timeoutOneDraft = true
  await assert.rejects(
    service.generateMinutes(timeoutDir, captions, {
      minutesLanguage: 'auto',
      minutesModel: 'auto',
      minutesEffort: 'auto',
    }),
    error => error.code === 'timeout',
  )
  assert.equal(
    calls.filter(call => call.kind === 'minutes').length,
    chunks.length,
    'a timed-out part is not retried, so the slow model is not queued twice',
  )
  assert.equal(existsSync(join(timeoutDir, 'minutes.md')), false, 'a timed-out run writes no minutes')
  console.log('long minutes: all assertions passed')
} catch (error) {
  failure = error
} finally {
  rmSync(root, { recursive: true, force: true })
}
if (failure) {
  console.error('long minutes: FAILED')
  console.error(failure.stack || failure)
  process.exit(1)
}
process.exit(0)
