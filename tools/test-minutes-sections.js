/**
 * The richer minutes: 速览, 章节 with a time axis, 问答, 关键指标 — each claim
 * verified like every other, a metric's value checked against its own quote.
 *
 *   node tools/test-minutes-sections.js
 */
import assert from 'node:assert/strict'
import { applyVerification, buildMinutes, inspectDraft } from '../lib/minutes-verify.js'

const captions = [
  {
    id: 's0001',
    t0: 2,
    t1: 6,
    text: '今天是一对多路演，介绍京东物流仓储项目的估值。',
    lang: 'zh',
    source: 'remote',
    speaker: 1,
    speakerName: '主讲',
  },
  {
    id: 's0002',
    t0: 65,
    t1: 70,
    text: '合肥项目一半租给物流租户，另一半租给宝马，出租率百分之百。',
    lang: 'zh',
    source: 'remote',
    speaker: 1,
    speakerName: '主讲',
  },
  {
    id: 's0003',
    t0: 400,
    t1: 406,
    text: '估值单价大概是3700元，发行规模十点二六亿。',
    lang: 'zh',
    source: 'remote',
    speaker: 1,
    speakerName: '主讲',
  },
  {
    id: 's0004',
    t0: 741,
    t1: 746,
    text: '投资人有没有问题？如果没有，我们下周开始确认大会流程。',
    lang: 'zh',
    source: 'remote',
    speaker: 1,
    speakerName: '主讲',
  },
  { id: 's0005', t0: 750, t1: 754, text: '想请教一下续租的租金是怎么定的？', lang: 'zh', source: 'mic', speaker: 1 },
  {
    id: 's0006',
    t0: 755,
    t1: 760,
    text: '续租租金按市场价再打九折左右。',
    lang: 'zh',
    source: 'remote',
    speaker: 1,
    speakerName: '主讲',
  },
]
const ev = (id, quote) => [{ id, quote }]
const draft = {
  title: '京东物流路演',
  overview: {
    type: { text: '这是一场面向投资人的线上一对多路演。', evidence: ev('s0001', '一对多路演') },
    participants: { text: '主讲人介绍项目，投资人提问。', evidence: ev('s0004', '投资人有没有问题') },
    takeaways: [
      { text: '合肥项目出租率为百分之百。', evidence: ev('s0002', '出租率百分之百') },
      { text: '估值单价约为 3700 元。', evidence: ev('s0003', '3700元') },
    ],
    nextSteps: [{ text: '下周开始为期一个月的确认大会流程。', evidence: ev('s0004', '下周开始确认大会流程') }],
  },
  chapters: [
    {
      title: '项目与租户',
      summary: [{ text: '合肥项目一半租给物流租户，一半租给宝马。', evidence: ev('s0002', '一半租给物流租户') }],
    },
    {
      title: '估值与发行',
      summary: [
        { text: '估值单价约 3700 元。', evidence: ev('s0003', '3700元') },
        { text: '发行规模十点二六亿。', evidence: ev('s0003', '十点二六亿') },
      ],
    },
  ],
  qa: [
    {
      question: { text: '续租租金如何确定？', evidence: ev('s0005', '续租的租金是怎么定的') },
      answer: { text: '按市场价再打约九折。', evidence: ev('s0006', '再打九折左右') },
    },
  ],
  metrics: [
    { label: '估值单价', value: '3700元', display: '3700 元/㎡', evidence: ev('s0003', '3700元') },
    { label: '出租率', value: '100%', evidence: ev('s0002', '出租率百分之百') },
    { label: '发行规模', value: '十点二六亿', evidence: ev('s0003', '十点二六亿') },
  ],
  summary: [{ text: '会议最后更新了时间表。', evidence: ev('s0004', '下周开始确认大会流程') }],
  decisions: [],
  actions: [],
  openQuestions: [],
}

const prepared = inspectDraft(draft, captions)
const sections = prepared.claims.map(claim => claim.section)
assert.deepEqual(
  sections.slice(0, 6),
  ['overview-type', 'overview-participants', 'overview-takeaway', 'overview-takeaway', 'overview-next', 'chapter'],
  'overview and chapters come first, in the order the page shows them',
)
assert.equal(prepared.claims.filter(claim => claim.section === 'chapter').length, 3)
assert.equal(
  prepared.claims.filter(claim => claim.section === 'summary').length,
  0,
  'a model summary is dropped once chapters carry the detail',
)
const chapters = prepared.claims.filter(claim => claim.section === 'chapter')
assert.deepEqual(
  chapters.map(claim => claim.fields.chapter),
  [1, 2, 2],
  'chapter claims carry their chapter number',
)
assert.equal(chapters[0].fields.chapterTitle, '项目与租户')
const qaClaims = prepared.claims.filter(claim => claim.section.startsWith('qa-'))
assert.deepEqual(
  qaClaims.map(claim => [claim.section, claim.fields.qa]),
  [
    ['qa-question', 1],
    ['qa-answer', 1],
  ],
  'a question and its answer share a pair number',
)
const metrics = prepared.claims.filter(claim => claim.section === 'metric')
assert.deepEqual(
  metrics.map(claim => [claim.fields.label, claim.fields.value]),
  [
    ['估值单价', '3700元'],
    ['出租率', '100%'],
    ['发行规模', '十点二六亿'],
  ],
)
assert.deepEqual(metrics[0].issues, [], 'a value copied from its quote passes')
assert.deepEqual(
  metrics[1].issues.map(issue => issue.code),
  ['metric-value-not-in-quote'],
  'a value rewritten by the model (100% for 百分之百) is flagged',
)
assert.deepEqual(metrics[2].issues, [])

const supported = ids => ({
  verdicts: ids.map(([claimId, id, quote]) => ({
    claimId,
    status: 'supported',
    reason: 'ok',
    supporting: [{ id, quote }],
  })),
})
const verdicts = supported(prepared.claims.map(claim => [claim.id, claim.evidence[0].id, claim.evidence[0].quote]))
const verified = applyVerification(prepared, verdicts, captions)
const built = buildMinutes({ ...verified, title: prepared.title, language: 'zh' }, { writer: 'test' })
const md = built.markdown
assert.ok(md.includes('## [速览](#s0001)'), 'the overview heading jumps to its first evidence')
assert.ok(md.includes('这是一场面向投资人的线上一对多路演。'), 'type and participants are stated')
assert.ok(
  md.includes('### [核心结论](#s0002)') && md.includes('### [下一步](#s0004)'),
  'takeaways and next steps are clickable headings',
)
assert.ok(!md.includes('## 概要'), 'the old brief paragraph gives way to the overview')
assert.ok(md.includes('## 会议要点'), 'chapters follow')
assert.ok(
  md.includes('### [01:05 项目与租户](#s0002)'),
  'a chapter heading carries the time of its first evidence and jumps as a title',
)
assert.ok(md.includes('### [06:40 估值与发行](#s0003)'), 'the second chapter starts at its own first evidence')
const overviewMd = md.slice(md.indexOf('## [速览]'), md.indexOf('## 会议要点'))
assert.equal(
  (overviewMd.match(/\[[^\]]+\]\(#s\d+\)/g) ?? []).length,
  3,
  'only the three overview titles jump; bullets carry no speaker links',
)
const chaptersMd = md.slice(md.indexOf('## 会议要点'), md.indexOf('## 问答'))
assert.equal(
  (chaptersMd.match(/\[[^\]]+\]\(#s\d+\)/g) ?? []).length,
  2,
  'only chapter titles jump; chapter bullets carry no speaker links',
)
assert.ok(
  md.includes('- 合肥项目一半租给物流租户，一半租给宝马。\n'),
  'a chapter bullet is plain text with its verification note only',
)
assert.ok(
  md.includes('## 问答') && md.includes('**问: 续租租金如何确定？**') && md.includes('答: 按市场价再打约九折。'),
  'Q&A pairs are rendered',
)
assert.ok(md.includes('## 关键指标'), 'key figures follow')
assert.ok(md.includes('| 估值单价 | 3700 元/㎡ |'), 'a metric shows its scannable spelling when the model gave one')
assert.ok(md.includes('| 发行规模 | 十点二六亿 |'), 'a metric without a display spelling shows the verbatim value')
assert.ok(md.includes('| 出租率 | 100% |'), 'a flagged metric still renders, with its annotation in the evidence cell')
assert.ok(
  md.indexOf('## [速览]') < md.indexOf('## 会议要点') &&
    md.indexOf('## 会议要点') < md.indexOf('## 问答') &&
    md.indexOf('## 问答') < md.indexOf('## 关键指标'),
  'sections keep their order',
)
assert.ok(
  !md.includes('## 摘要') && !md.includes('会议最后更新了时间表。'),
  'the duplicate summary is not rendered when chapters carry the detail',
)

// A draft without the new sections renders exactly as before.
const legacy = inspectDraft(
  {
    title: 't',
    brief: {
      paragraph: [{ text: '合肥项目一半租给物流租户，一半租给宝马。', evidence: ev('s0002', '一半租给物流租户') }],
    },
    summary: [{ text: '会议最后更新了时间表。', evidence: ev('s0004', '下周开始确认大会流程') }],
  },
  captions,
)
const legacyBuilt = buildMinutes(
  {
    ...applyVerification(
      legacy,
      supported([
        ['c001', 's0002', '一半租给物流租户'],
        ['c002', 's0004', '下周开始确认大会流程'],
      ]),
      captions,
    ),
    title: 't',
    language: 'zh',
  },
  { writer: 'test' },
)
assert.ok(
  legacyBuilt.markdown.includes('## 概要') && !legacyBuilt.markdown.includes('## 速览'),
  'a legacy draft keeps its brief',
)
assert.ok(
  legacyBuilt.markdown.includes('## 摘要') && legacyBuilt.markdown.includes('会议最后更新了时间表。'),
  'a draft without chapters still renders its summary',
)

console.log('minutes sections: all checks passed')
