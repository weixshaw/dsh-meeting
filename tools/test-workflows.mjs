/**
 * Workflow guardrails: the pull-request gate must run on a runner that is
 * actually free, macOS coverage must still exist, and no workflow may depend on
 * a paid runner.
 *
 * The hosted macOS pool can leave a job unacquired for longer than GitHub's
 * queue timeout, at which point the job is cancelled before its first step and
 * the whole run is red. These assertions pin the split: `quality` gates pushes
 * and pull requests on hosted Linux, while `macos-quality` keeps the same
 * `pnpm check` on a hosted macOS runner on a schedule and by manual dispatch.
 *
 *   node tools/test-workflows.mjs
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const dir = join(ROOT, '.github', 'workflows')
const read = name => readFileSync(join(dir, name), 'utf8')
const names = readdirSync(dir)
  .filter(name => name.endsWith('.yml'))
  .sort()

/** The lines of the top-level `on:` block, excluding comments. */
const triggerBlock = text => {
  const lines = text.split('\n')
  const start = lines.indexOf('on:')
  assert.notEqual(start, -1, 'workflow declares an on: block')
  const out = []
  for (const line of lines.slice(start + 1)) {
    if (line && !/^\s/.test(line)) break
    if (line.trim().startsWith('#')) continue
    out.push(line)
  }
  return out.join('\n')
}

/** Job name -> lines under that job, from the top-level `jobs:` block. */
const jobsOf = text => {
  const lines = text.split('\n')
  const start = lines.indexOf('jobs:')
  assert.notEqual(start, -1, 'workflow declares a jobs: block')
  const jobs = new Map()
  let current = null
  for (const line of lines.slice(start + 1)) {
    const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line)
    if (header) {
      current = []
      jobs.set(header[1], current)
      continue
    }
    if (!line.trim().startsWith('#') && /^\S/.test(line)) current = null
    if (current) current.push(line)
  }
  return jobs
}

const runsOnOf = lines => {
  const line = lines.find(item => /^\s+runs-on:/.test(item))
  assert.ok(line, 'job declares runs-on')
  return line.replace(/^\s+runs-on:\s*/, '').trim()
}

const timeoutOf = lines => {
  const line = lines.find(item => /^\s+timeout-minutes:/.test(item))
  assert.ok(line, 'job declares a timeout')
  return Number(line.replace(/^\s+timeout-minutes:\s*/, '').trim())
}

// ——— quality: the push and pull-request gate runs where a runner is free ———
const quality = read('quality.yml')
const qualityTriggers = triggerBlock(quality)
assert.match(qualityTriggers, /^ {2}push:/m, 'quality runs on push')
assert.match(
  qualityTriggers,
  /^ {2}push:\n {4}branches:\s*\[main\]$/m,
  'pushes to feature branches are checked through pull_request only, not twice',
)
assert.match(qualityTriggers, /^ {2}pull_request:/m, 'quality runs on pull requests')
assert.match(quality, /^\s+cancel-in-progress: true$/m, 'quality cancels superseded runs')
assert.match(
  quality,
  /group: .*github\.event\.pull_request\.number \|\| github\.ref/,
  'the concurrency group follows the PR or branch, not the head SHA',
)
const qualityJobs = jobsOf(quality)
assert.deepEqual([...qualityJobs.keys()], ['check'], 'quality has one gate job')
const qualityLines = qualityJobs.get('check')
assert.equal(runsOnOf(qualityLines), 'ubuntu-latest', 'the pull-request gate uses a hosted Linux runner')
assert.ok(qualityLines.join('\n').includes('pnpm check'), 'the gate runs pnpm check')
assert.ok(timeoutOf(qualityLines) <= 30, 'the Linux gate has a short timeout')

// ——— macos-quality: real macOS coverage, never in the way of a merge ———
const macos = read('macos-quality.yml')
const macosTriggers = triggerBlock(macos)
assert.match(macosTriggers, /^ {2}schedule:/m, 'macOS coverage runs on a schedule')
assert.match(macosTriggers, /^ {2}workflow_dispatch:/m, 'macOS coverage can be dispatched by hand')
assert.doesNotMatch(
  macosTriggers,
  /^ {2}pull_request:/m,
  'a starved macOS runner must not decide whether a pull request passes',
)
assert.doesNotMatch(macosTriggers, /^ {2}push:/m, 'a starved macOS runner must not turn every push to main red')
const macosJobs = jobsOf(macos)
assert.deepEqual([...macosJobs.keys()], ['check'], 'macOS coverage runs the same single job')
const macosLines = macosJobs.get('check')
assert.equal(runsOnOf(macosLines), 'macos-15-intel', 'macOS coverage stays on a hosted macOS runner')
assert.ok(macosLines.join('\n').includes('pnpm check'), 'macOS coverage runs pnpm check')
assert.ok(timeoutOf(macosLines) >= 30, 'macOS coverage keeps enough time for the native checks')

// ——— sidecar build still targets macOS ———
const sidecars = jobsOf(read('macos-sidecars.yml'))
assert.equal(runsOnOf(sidecars.get('build')), 'macos-15-intel', 'the sidecar build keeps its hosted macOS runner')

// ——— no workflow may ask for a paid runner ———
const freeRunner = /^(ubuntu-(latest|22\.04|24\.04)|macos-(13|14|15)(-intel)?|windows-(latest|2022|2025))$/
const paidRunner = /(?:-large|-xlarge|[0-9]+-cores|gpu)/i
for (const name of names) {
  const jobs = jobsOf(read(name))
  for (const [job, lines] of jobs) {
    const runner = runsOnOf(lines)
    assert.equal(paidRunner.test(runner), false, `${name}:${job} must not use a paid runner (${runner})`)
    assert.match(runner, freeRunner, `${name}:${job} uses a standard hosted runner (${runner})`)
  }
}

console.log(`workflows: ${names.length} workflow files satisfy runner and gate rules`)
