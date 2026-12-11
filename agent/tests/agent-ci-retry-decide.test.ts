// agent-ci-retry.yml: a red check starts a fix run per head while the fixes make progress (no try cap); green checks start
// one wrap-up (scripts/issue-sweep.ts wrapupDecision).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { wrapupDecision } from '../../scripts/issue-sweep.js'

const wf = parseYaml(readFileSync(new URL('../../.github/workflows/agent-ci-retry.yml', import.meta.url), 'utf8'))
const steps: any[] = wf.jobs.decide.steps
const run = String(steps.find((s) => s.id === 'decide').run)
const py = run.split("<<'PY'\n")[1].split('\nPY\n')[0]
const HEAD = 'a'.repeat(40), OLD = 'b'.repeat(40), OLDER = 'c'.repeat(40)
const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60e3).toISOString().replace(/\.\d+Z$/, 'Z')
const c = (user: string, body: string, minAgo: number, on = 'pr') => ({ user, body, created_at: iso(minAgo), on })

function decide({ comments = [] as any[], retryRuns = [] as string[], branch = 'auto/12-x', workflow = 'typecheck', failed = null as string[] | null } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'ci-retry-'))
  try {
    const w = (f: string, rows: any[], json = true) => writeFileSync(join(tmp, f), rows.map((r) => (json ? JSON.stringify(r) : r) + '\n').join(''))
    w('comments.ndjson', comments); w('runs.txt', retryRuns, false); writeFileSync(join(tmp, 'out'), '')
    if (failed) w('failed.txt', failed, false)
    const r = spawnSync('python3', ['-I', '-', join(tmp, 'comments.ndjson'), join(tmp, 'runs.txt'), ...(failed ? [join(tmp, 'failed.txt')] : [])], { input: py, encoding: 'utf8', env: {
      ...process.env, RUNNER_TEMP: tmp, GITHUB_OUTPUT: join(tmp, 'out'), OWNER: 'Erriccc', HEAD_SHA: HEAD, PR: '40', ISSUE: '12', BRANCH: branch,
      WORKFLOW: workflow, RUN_URL: 'u' } })
    assert.equal(r.status, 0, r.stderr)
    const out = Object.fromEntries(readFileSync(join(tmp, 'out'), 'utf8').trim().split('\n').map((l) => l.split('=')))
    return { ...out, comment: readFileSync(join(tmp, 'retry-comment.md'), 'utf8'), log: r.stdout.trim() }
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}
const BOT = 'osborn-voice-native[bot]'
const mark = (sha: string, n: number, minAgo: number, w = '') => c(BOT, `x\n<!-- agent-ci-retry:retry sha=${sha} n=${n}${w ? ` wf=${w}` : ''} -->`, minAgo)

// Red: one fix run per head, numbered, no cap of 2; the marker names the failing check.
let d = decide()
assert.equal(d.action, 'retry'); assert.equal(d.attempt, '1'); assert.equal(d.pr, '40')
assert.match(d.comment, /Starting automatic fix try 1\.\n/)
assert.match(d.comment, new RegExp(`<!-- agent-ci-retry:retry sha=${HEAD} n=1 wf=typecheck -->`))
d = decide({ comments: [mark(OLDER, 1, 50, 'agent-tests'), mark(OLD, 2, 30, 'agent-review')], retryRuns: [iso(50), iso(30)] })
assert.equal(d.action, 'retry', 'a third try while each try fixed the check that started it'); assert.equal(d.attempt, '3')
assert.doesNotMatch(d.comment, /of 2/)
assert.equal(decide({ comments: [mark(HEAD, 1, 5, 'typecheck')] }).action, 'skip', 'one retry per head commit')
assert.equal(decide({ branch: 'feature/x' }).action, 'skip', 'not an agent PR')
// No progress: the check that started the last fix run failed again on its commit -> the owner is asked.
d = decide({ comments: [mark(OLD, 1, 30, 'typecheck')], retryRuns: [iso(30)] })
assert.equal(d.action, 'stop'); assert.equal(d.attempt, ''); assert.equal(d.pr, undefined)
assert.match(d.comment, /^Question for owner: typecheck failed again on aaaaaaa \(u\)/)
assert.match(d.comment, new RegExp(`<!-- agent-ci-retry:stop sha=${HEAD} -->\\n$`))
assert.equal(decide({ comments: [mark(OLDER, 1, 50, 'typecheck'), mark(OLD, 2, 30, 'agent-tests')] }).action, 'retry', 'only the newest fix run counts')
assert.equal(decide({ comments: [mark(OLD, 1, 30, 'typecheck'), c(BOT, `<!-- agent-ci-retry:stop sha=${OLD} -->`, 20)], workflow: 'agent-tests' }).action, 'skip', 'stopped until /agent')
assert.equal(decide({ comments: [mark(OLD, 1, 30, 'typecheck'), c('Erriccc', '/agent try again', 20)] }).action, 'retry', 'an owner /agent allows new tries')
assert.equal(decide({ comments: [mark(OLD, 1, 30)] }).action, 'retry', 'a marker without wf= is unknown: retry')
assert.match(decide({ comments: [mark(OLD, 1, 30)] }).comment, /n=2 wf=typecheck -->/)
// Every check failed on the head goes in the marker (the triggering one first); any of them failing again stops.
assert.match(decide({ failed: [`${HEAD} frontend-lint`, `${HEAD} agent-tests`, `${OLD} typecheck`] }).comment, /n=1 wf=typecheck,agent-tests,frontend-lint -->/)
d = decide({ comments: [mark(OLD, 1, 30, 'agent-tests,typecheck')], workflow: 'typecheck' })
assert.equal(d.action, 'stop', 'a listed check that was not the trigger failed again'); assert.match(d.comment, /^Question for owner: typecheck failed again/)
assert.equal(decide({ comments: [mark(OLD, 1, 30, 'agent-tests,typecheck')], workflow: 'frontend-lint' }).action, 'retry', 'only other checks failing is progress')
d = decide({ comments: [mark(OLD, 1, 30, 'agent-tests')], workflow: 'frontend-lint', failed: [`${HEAD} typecheck`, `${OLD} typecheck`] })
assert.equal(d.action, 'stop', 'a check that failed on the old head after its marker counts too'); assert.match(d.comment, /^Question for owner: typecheck failed again/)
assert.equal(decide({ comments: [mark(OLD, 1, 30)], workflow: 'agent-review', failed: [`${OLD} agent-review`] }).action, 'stop', 'an old marker without wf= uses the failed runs')
assert.equal(decide({ comments: [mark(OLD, 1, 30, 'typecheck')], workflow: 'agent-tests', failed: [`${OLD} agent-tests`] }).action, 'stop')
assert.equal(decide({ comments: [mark(OLD, 1, 30, 'typecheck')], workflow: 'agent-tests', failed: ['junk', `${OLD} a;b`] }).action, 'retry', 'unreadable lines are ignored')

// Green: one wrap-up when agent-review and every other check passed.
const greenRuns = [{ id: 1, name: 'typecheck (agent)', status: 'completed', conclusion: 'success' }, { id: 2, name: 'post', status: 'completed', conclusion: 'success' }]
const reviewOk = [{ context: 'agent-review', state: 'success', description: 'steward and pre-PR review passed' }]
const now = Date.now()
const gc = (login: string, body: string, minAgo: number) => ({ user: { login }, body, created_at: iso(minAgo) })
const wrap = (o: any = {}) => wrapupDecision({ branch: 'auto/12-x', pr: 40, issue: 12, sha: HEAD, checkRuns: greenRuns, statuses: reviewOk, now, ...o }).action
assert.equal(wrap(), 'wrapup')
assert.equal(wrap({ statuses: [{ context: 'agent-review', state: 'success', description: '2 minor finding(s)' }] }), 'wrapup', 'MINOR-only findings still wrap up (kept a draft)')
assert.equal(wrap({ statuses: [{ context: 'agent-review', state: 'success', description: '2 non-blocking finding(s)' }] }), 'wrapup', 'MAJOR/MINOR notes still wrap up (kept a draft)')
assert.equal(wrap({ statuses: [] }), 'skip', 'no agent-review verdict yet')
assert.equal(wrap({ statuses: [{ context: 'agent-review', state: 'pending', description: '' }] }), 'skip')
assert.equal(wrap({ statuses: [{ context: 'agent-review', state: 'success', description: 'not an agent PR' }] }), 'skip')
assert.equal(wrap({ statuses: [...reviewOk, { context: 'deploy', state: 'failure', description: '' }] }), 'skip', 'every status green')
assert.equal(wrap({ checkRuns: [...greenRuns, { id: 3, name: 'test', status: 'in_progress', conclusion: null }] }), 'skip', 'a check still running')
assert.equal(wrap({ checkRuns: [...greenRuns, { id: 3, name: 'test', status: 'completed', conclusion: 'failure' }] }), 'skip', 'a red check')
assert.equal(wrap({ checkRuns: [...greenRuns, { id: 3, name: 'test', status: 'completed', conclusion: 'failure' }, { id: 4, name: 'test', status: 'completed', conclusion: 'success' }] }), 'wrapup', 'the newest run of a check counts')
assert.match((wrapupDecision({ branch: 'auto/12-x', pr: 40, sha: HEAD, checkRuns: [{ id: 3, name: 'test', status: 'queued' }], statuses: reviewOk }) as any).reason, /checks not done: test/)
assert.equal(wrap({ dispatchedTitles: [`Wrap-up pr-40 ${HEAD}`] }), 'skip', 'at most one wrap-up per head')
assert.equal(wrap({ dispatchedTitles: [`Wrap-up pr-40 ${OLD}`] }), 'wrapup', 'an older head does not count')
for (const t of ['Continue pr-40 try 2', 'CI retry pr-40 try 1', 'Rework pr-40 try 1', `Wrap-up pr-40 ${OLD}`, 'Start issue-12'])
  assert.equal(wrap({ liveTitles: [t] }), 'skip', `live run: ${t}`)
assert.equal(wrap({ liveTitles: ['Continue pr-400 try 1', 'Start issue-120'] }), 'wrapup', 'other PRs are not this one')
assert.equal(wrap({ prComments: [gc('Erriccc', '/agent go', 10)] }), 'skip', 'an owner /agent run with no result yet')
assert.equal(wrap({ issueComments: [gc('Erriccc', '/agent go', 10)] }), 'skip', 'an owner /agent on the issue too')
assert.equal(wrap({ prComments: [gc('Erriccc', '/agent go', 30), gc('github-actions[bot]', 'Issue agent result (run x):', 5)] }), 'wrapup', 'that run has ended')
assert.equal(wrap({ prComments: [gc('Erriccc', '/agent go', 300)] }), 'wrapup', 'an old /agent with no result is not live (90 min job limit)')
assert.equal(wrap({ prComments: [gc('Erriccc', '/agent go', 130)] }), 'skip', 'an /agent queued behind another run is still live')
assert.equal(wrap({ prComments: [gc('Erriccc', '/agent go', 160)] }), 'wrapup')
const targetTitles = ['Fix the thing', 'The thing is broken']
for (const t of targetTitles)
  assert.equal(wrap({ liveEventTitles: [t], targetTitles }), 'skip', `a queued or running comment run on the PR or issue: ${t}`)
assert.equal(wrap({ liveEventTitles: ['Another issue'], targetTitles }), 'wrapup', 'a comment run on another issue')
assert.equal(wrap({ liveEventTitles: [''], targetTitles: ['', ''] }), 'wrapup', 'an empty title matches nothing')
assert.equal(wrap({ branch: 'feature/x' }), 'skip', 'not an agent PR')
assert.equal(wrap({ branch: 'feature/x', issue: null, prComments: [gc('Erriccc', '/agent go', 300)] }), 'wrapup', 'an owner /agent PR')
assert.equal(wrap({ branch: 'feature/x', issue: null, prComments: [gc('someone', '/agent go', 300)] }), 'skip', 'only the owner')

// A passing check is decided unless it ran on main (a merge has no PR to wrap up); agent-review on any branch, as its
// dispatched runs report main's branch. An agent-review run, pass or failure, is
// keyed by its title (its branch is main's), so different PRs never share a pending decision slot.
const job = wf.jobs.decide
assert.doesNotMatch(String(job.if), /startsWith\(github\.event\.workflow_run\.head_branch, 'auto\/'\)/)
assert.match(String(job.if), /conclusion == 'success' &&\s+\(github\.event\.workflow_run\.name == 'agent-review' \|\| github\.event\.workflow_run\.head_branch != 'main'\)/)
assert.match(String(job.concurrency.group), /name == 'agent-review' && github\.event\.workflow_run\.display_title \|\| github\.event\.workflow_run\.head_branch \}\}$/)
assert.match(String(job.concurrency.group), /conclusion == 'success' && 'wrapup-' \|\| ''/)
// The progress rule's failed-check lookup names every retried check: the trigger list less the iOS builds (no retry) and
// agent-review (looked up by its title).
const looked = [...new Set([...run.matchAll(/\.name == "([\w.-]+)"/g)].map((m) => m[1]))].sort()
assert.deepEqual(looked, wf.on.workflow_run.workflows.filter((n: string) => !['ios-build', 'rn-ios-build', 'agent-review'].includes(n)).sort())

// The workflow: the TS decision runs from the default branch's code with the repo token, before any App token, and
// only its last line "wrapup" dispatches.
const at = (id: string) => steps.findIndex((s) => s.id === id)
const checkout = steps.find((s) => String(s.uses ?? '').startsWith('actions/checkout@'))
assert.equal(checkout.with.ref, '${{ github.event.repository.default_branch }}'); assert.equal(checkout.with['persist-credentials'], false)
const w = steps[at('wrapup')]
assert.equal(w.env.GH_TOKEN, '${{ secrets.GITHUB_TOKEN }}')
assert.match(w.run, /scripts\/issue-sweep\.ts --wrapup /)
assert.ok(at('wrapup') < at('app-token') && at('app-token') < at('decide'))
for (const id of ['wrapup', 'app-token', 'decide']) assert.match(String(steps[at(id)].if), /steps\.head\.outputs\.pr != ''/)
assert.match(String(steps[at('app-token')].if), /conclusion == 'failure'/)
assert.doesNotMatch(JSON.stringify(steps), /checks\.ndjson|statuses\.ndjson|titles\.txt|live\.txt/, 'no Python copy of the green or live checks')
{
  const tmp = mkdtempSync(join(tmpdir(), 'ci-wrapup-'))
  try {
    const step = (out: string) => {
      writeFileSync(join(tmp, 'out'), '')
      const script = w.run.replace(/out=\$\(npx[\s\S]*?\|\| out='skip the wrap-up decision failed'/, 'out="$OUT"')
      const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: join(tmp, 'out'), PR: '40', OUT: out } })
      assert.equal(r.status, 0, r.stderr)
      return readFileSync(join(tmp, 'out'), 'utf8')
    }
    assert.equal(step('npm noise\nwrapup'), 'pr=40\nattempt=1\nmode=wrapup\n')
    assert.equal(step('skip a wrap-up run already started for aaaaaaa'), '')
    assert.equal(step('wrapup\nskip x'), '', 'only the last line counts')
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}
console.log('agent-ci-retry-decide ok')
