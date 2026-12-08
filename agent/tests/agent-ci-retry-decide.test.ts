// The sweep (scripts/issue-sweep.ts planCi, #1009): a red check starts a fix run per head while the fixes make progress (no try cap); green checks start
// one wrap-up (wrapupDecision).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { retryDecision, wrapupDecision } from '../../scripts/issue-sweep.js'

// Until /apply-workflows replaces agent-ci-retry.yml, its Python `decide` step still makes this decision: run every row through both and compare.
// The comparison drops out once the stub (no decide job) is applied.
const wfFile = new URL('../../.github/workflows/agent-ci-retry.yml', import.meta.url)
const wfText = existsSync(wfFile) ? readFileSync(wfFile, 'utf8') : ''
// The Python heredoc of the decide step, dedented (a text cut, so this test needs no yaml install).
const heredoc = /^( *)python3 -I - [^\n]*<<'PY'\n([\s\S]*?)\n\1PY\n/m.exec(wfText)
const live = wfText.includes('decide:') && !!heredoc
const py = live ? heredoc![2].split('\n').map((l) => l.slice(heredoc![1].length)).join('\n') : ''

const HEAD = 'a'.repeat(40), OLD = 'b'.repeat(40), OLDER = 'c'.repeat(40)
const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60e3).toISOString().replace(/\.\d+Z$/, 'Z')
const c = (user: string, body: string, minAgo: number, on = 'pr') => ({ user: { login: user }, body, created_at: iso(minAgo), on })

// The decision the sweep makes for a red head (was inline Python in agent-ci-retry.yml, one per check event).
function decide({ comments = [] as any[], retryRuns = [] as string[], branch = 'auto/12-x', workflow = 'typecheck', failed = null as string[] | null } = {}) {
  const failedByHead: Record<string, string[]> = {}
  for (const l of failed ?? []) { const [sha, name] = l.split(' '); if (/^[0-9a-f]{40}$/.test(sha ?? '') && name && /^[\w.-]+$/.test(name)) (failedByHead[sha] ??= []).push(name) }
  failedByHead[HEAD] = [...new Set([workflow, ...(failedByHead[HEAD] ?? [])])]
  const d: any = retryDecision({ branch, head: HEAD, failedByHead, comments, retryRuns, runUrl: 'u', first: workflow, owner: 'Erriccc' })
  if (live) {
    const tmp = mkdtempSync(join(tmpdir(), 'ci-retry-'))
    try {
      const w = (f: string, rows: string[]) => writeFileSync(join(tmp, f), rows.map((r) => r + '\n').join(''))
      w('comments.ndjson', comments.map((x) => JSON.stringify({ ...x, user: x.user.login }))); w('runs.txt', retryRuns); writeFileSync(join(tmp, 'out'), '')
      if (failed) w('failed.txt', failed)
      const r = spawnSync('python3', ['-I', '-', join(tmp, 'comments.ndjson'), join(tmp, 'runs.txt'), ...(failed ? [join(tmp, 'failed.txt')] : [])], { input: py, encoding: 'utf8', env: {
        ...process.env, RUNNER_TEMP: tmp, GITHUB_OUTPUT: join(tmp, 'out'), OWNER: 'Erriccc', HEAD_SHA: HEAD, PR: '40', ISSUE: '12', BRANCH: branch, WORKFLOW: workflow, RUN_URL: 'u' } })
      assert.equal(r.status, 0, r.stderr)
      const out = Object.fromEntries(readFileSync(join(tmp, 'out'), 'utf8').trim().split('\n').map((l) => l.split('=')))
      assert.equal(out.action, d.action, `agent-ci-retry.yml's Python and retryDecision agree (${workflow}, ${comments.length} comments)`)
      if (d.action !== 'skip') assert.equal(readFileSync(join(tmp, 'retry-comment.md'), 'utf8'), d.comment, 'the same comment')
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  }
  return { action: d.action, attempt: d.attempt ? String(d.attempt) : '', comment: d.comment ?? '', pr: d.action === 'retry' ? '40' : undefined }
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

console.log('agent-ci-retry-decide ok')
