// Run: npx tsx agent/tests/issue-fanout.test.ts
// "/agent each" fan-out (scripts/issue-fanout.ts): which issues it asks for, which may run, and how related ones cluster.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse as parseYaml } from 'yaml'
import { isEach, requested, ineligible, clusters, paths, prGroups, liveIssues, HUB, CAP,
  coordinatorList, coordinatorComment, coordinatorRun, filedThisRun, COORDINATOR_MARKER, COORDINATOR_BOT, LIST_MAX } from '../../scripts/issue-fanout.js'

// Only "/agent each" fans out; a plain /agent that names issues stays one run.
assert.ok(isEach('/agent each'))
assert.ok(isEach('/agent each #12 #34'))
assert.ok(isEach('/agent each\nplease'))
for (const b of ['/agent', '/agent fix #12 and #34', '/agent eachother', ' /agent each', 'hey /agent each']) assert.ok(!isEach(b), b)

// Explicit refs win; on the ledger, every open issue; else the umbrella's unticked task list (body and checklist comment).
const umbrella = { number: 5, body: 'Plan\n- [ ] #7 first\n- [x] #8 done\n- [ ] see #9\ntext #10' }
assert.deepEqual(requested({ comment: '/agent each #12 #34 #12', umbrella, allOpen: [1, 2] }), [12, 34])
assert.deepEqual(requested({ comment: '/agent each', umbrella, allOpen: [1, 2], fanoutComments: ['<!-- agent-fanout -->\n- [ ] #11'] }), [7, 9, 11])
assert.deepEqual(requested({ comment: '/agent each', umbrella: { number: 3 }, allOpen: [1, 2, 3, 4], ledger: 3 }), [1, 2, 4], 'the ledger means every open issue, not itself')
assert.deepEqual(requested({ comment: '/agent each #5 #6', umbrella, allOpen: [] }), [6], 'never the umbrella itself')
assert.deepEqual(requested({ comment: '/agent each #1e293b', umbrella: { number: 5 }, allOpen: [] }), [], 'a hex colour is not an issue')

// Only open issues the owner or the loop's bots wrote, not PRs, not parked.
const skip = new Set([40])
const issue = (n: number, login = 'Erriccc', extra = {}) => ({ number: n, state: 'open', user: { login }, ...extra })
assert.equal(ineligible(issue(1), skip), null)
assert.equal(ineligible(issue(2, 'osborn-voice-native[bot]'), skip), null)
assert.equal(ineligible(issue(3, 'github-actions[bot]'), skip), null)
assert.equal(ineligible(issue(4, 'stranger'), skip), 'not written by the owner')
assert.equal(ineligible(issue(5, 'Erriccc', { pull_request: {} }), skip), 'a pull request')
assert.equal(ineligible(issue(6, 'Erriccc', { state: 'closed' }), skip), 'closed')
assert.equal(ineligible(issue(40), skip), 'parked or awaiting a founder decision')
assert.equal(ineligible(null, skip), 'not an open issue')

// Clusters: duplicates, cross-links (body or the owner's comments) and shared paths; hubs join nothing; singletons stay.
assert.deepEqual([...paths('Touches `agent/src/index.ts` and .github/workflows/x.yml, not agent/ or foo/bar.ts')], ['agent/src/index.ts', '.github/workflows/x.yml'])
const iss = [
  { number: 1, body: 'see #2' },
  { number: 2, body: '' },
  { number: 3, body: 'bug in frontend/src/a.tsx' },
  { number: 4, body: 'also frontend/src/a.tsx' },
  { number: 5, body: '' },
  { number: 6, body: '' },
  { number: 7, body: '' },
]
assert.deepEqual(clusters(iss, { 5: 'owner: same as #6' }, [[7, 2]]), [[1], [2, 7], [3, 4], [5, 6]], '1 links only 2, not 7: no chain')
assert.deepEqual(clusters([{ number: 1, body: 'see #9' }, { number: 2, body: 'see #9' }]), [[1], [2]], 'citing the same outside issue is no relation')
assert.deepEqual(clusters([{ number: 1, body: 'see #2 #3' }, { number: 2, body: 'see #3' }, { number: 3, body: '' }]), [[1, 2, 3]], 'all directly linked')
// A link many issues share (an epic) or a common path is a hub: it joins nothing.
const many = Array.from({ length: HUB + 1 }, (_, i) => ({ number: 10 + i, body: 'part of #99, see CLAUDE.md and agent/src/index.ts' }))
assert.deepEqual(clusters(many), many.map((i) => [i.number]))
assert.deepEqual(clusters(many.slice(0, 2)), [[10, 11]], 'two issues sharing a path do cluster')
assert.deepEqual(clusters([{ number: 1, body: 'see #1' }]), [[1]], 'a self-link is not an edge')
// Issues one open PR already works on go to one run, which adopts that PR (linkedIssue: auto/<n>- branch, else Fixes/Refs).
const repo = { full_name: 'o/r' }
const groups = prGroups([
  { number: 50, head: { ref: 'auto/3-x', repo }, base: { repo }, body: 'Refs #4\nCloses on proof: #9' },
  { number: 51, head: { ref: 'feat/y', repo }, base: { repo }, body: 'Fixes #6' },
  { number: 52, head: { ref: 'auto/7-z', repo: { full_name: 'fork/r' } }, base: { repo }, body: 'Refs #5' },
])
assert.deepEqual(groups, [[3, 4, 9], [6]], 'a fork PR joins nothing')
assert.deepEqual(clusters([3, 4, 5, 9].map((number) => ({ number, body: '' })), {}, groups), [[3, 4, 9], [5]])
// A chain of cross-links and shared paths never makes one giant run (#764: 80 issues in one cluster): at most CAP each.
assert.equal(CAP, 3)
const chain = Array.from({ length: 80 }, (_, i) => ({ number: 100 + i,
  body: `${i ? `see #${99 + i}` : ''} touches agent/src/f${Math.floor(i / 2)}.ts and agent/src/g${Math.floor((i + 1) / 2)}.ts` }))
const capped = clusters(chain, { 150: 'owner: same as #170' }, [[100, 179], [120, 140]])
assert.deepEqual(capped.flat().sort((a, b) => a - b), chain.map((i) => i.number), 'every issue is in exactly one cluster')
assert.ok(capped.every((c) => c.length <= CAP), `cluster sizes ${capped.map((c) => c.length)}`)
assert.ok(capped.some((c) => c.includes(100) && c.includes(179)), 'a duplicate or PR group joins first')
assert.deepEqual(clusters(Array.from({ length: 7 }, (_, i) => ({ number: i + 1, body: i ? `see #${i}` : '' }))),
  [[1, 2], [3, 4], [5, 6], [7]], 'a chain never joins transitively')
assert.deepEqual(clusters([1, 2, 3, 4].map((number) => ({ number, body: '' })), {}, [[1, 2, 3, 4]]), [[1, 2, 3], [4]], 'a group past CAP: the rest alone')
assert.deepEqual(clusters([1, 2, 3].map((number) => ({ number, body: '' })), {}, [[1, 2, 3]], HUB, 2), [[1, 2], [3]], 'past the cap: a singleton')

// Issues a live run already works on: a "Start issue-N" title, and every issue on a fan-out line linking a live run.
const u = (id: number) => `https://github.com/o/r/actions/runs/${id}`
const live = liveIssues([{ id: 7, display_title: 'Start issue-87', html_url: u(7) }, { id: 8, display_title: 'Continue pr-768 try 1', html_url: u(8) }],
  [`<!-- agent-fanout -->\n- [ ] #87 #100 #105: ${u(7)}\n- [ ] #90 #91: ${u(9)}\n- [ ] #92: ${u(8)} (already running)`])
assert.deepEqual([...live.keys()].sort((a, b) => a - b), [87, 92, 100, 105], 'a finished run (9) covers nothing')
assert.equal(live.get(100), u(7))

// Coordinator comment: the marker as its first line, then exactly one `Buildable: #N ...` line; numbers only.
const M = COORDINATOR_MARKER
assert.deepEqual(coordinatorList(`${M}\nBuildable: #12 #34, #12 #7\n\n| #99 | done |`), [12, 34, 7])
assert.deepEqual(coordinatorList(`${M}\n\nBuildable: none\n- #5 done`), [])
for (const bad of [
  `x\n${M}\nBuildable: #1`, // marker not first
  `${M}\nDone: #3\nBuildable: #1`, // the list is not the next line
  `${M}\nBuildable: #1 and #2`, // words
  `${M}\nBuildable: #1; rm -rf /`, // shell text
  `${M}\nBuildable: $(id) #1`,
  `${M}\nBuildable: 12 34`, // no #
  `${M}\nBuildable: #12345678`, // over 7 digits
  `${M}\nBuildable:`,
  `${M}`,
  '',
]) assert.equal(coordinatorList(bad), null, bad)
assert.equal(coordinatorList(`${M}\nBuildable: ${Array.from({ length: LIST_MAX + 1 }, (_, i) => `#${i + 1}`).join(' ')}`), null, 'a list past LIST_MAX is refused, not cut')
assert.equal(coordinatorList(`${M}\nBuildable: ${Array.from({ length: LIST_MAX }, (_, i) => `#${i + 1}`).join(' ')}`)!.length, LIST_MAX)

// Provenance: only the newest coordinator comment, only the loop App's, only from this run.
const runStart = '2026-12-03T06:00:00Z'
const cm = (login: string, created_at: string, body = `${M}\nBuildable: #12 #13`) => ({ user: { login }, created_at, body })
assert.deepEqual(coordinatorComment([cm(COORDINATOR_BOT, '2026-12-03T06:30:00Z')], runStart), { numbers: [12, 13] })
assert.deepEqual(coordinatorComment([cm(COORDINATOR_BOT, '2026-12-03T05:59:59Z')], runStart), { reason: 'the newest coordinator comment is from an earlier run' })
assert.deepEqual(coordinatorComment([cm('Erriccc', '2026-12-03T06:30:00Z')], runStart), { reason: "the newest coordinator comment is not the loop App's" }, 'not even the owner')
assert.ok('reason' in coordinatorComment([cm('github-actions[bot]', '2026-12-03T06:30:00Z')], runStart), 'only the loop App, not the repo token')
assert.ok('reason' in coordinatorComment([cm(COORDINATOR_BOT, '2026-12-03T06:30:00Z'), cm('stranger', '2026-12-03T06:31:00Z', `${M}\nBuildable: #666`)], runStart),
  "a stranger's newer look-alike starts nothing (and never its list)")
assert.deepEqual(coordinatorComment([cm(COORDINATOR_BOT, '2026-12-03T06:31:00Z', `${M}\nBuildable: #20`), cm(COORDINATOR_BOT, '2026-12-03T06:30:00Z')], runStart), { numbers: [20] }, 'the newest by time')
assert.deepEqual(coordinatorComment([cm(COORDINATOR_BOT, '2026-12-03T06:30:00Z', `${M}\nBuildable: #1 && x`)], runStart), { reason: 'its Buildable line is not a list of #N' })
assert.deepEqual(coordinatorComment([cm(COORDINATOR_BOT, '2026-12-03T06:30:00Z', `quoted ${M}\nBuildable: #1`)], runStart), { reason: 'no coordinator comment' })
assert.ok('reason' in coordinatorComment([cm(COORDINATOR_BOT, '2026-12-03T06:30:00Z')], ''), 'no run start, nothing')
// The run: an owner /agent comment run, or the loop App's start for this same issue; never a continue, CI fix or rework.
assert.ok(coordinatorRun({ event: 'issue_comment', actor: { login: 'Erriccc' } }, 87))
assert.ok(coordinatorRun({ event: 'workflow_dispatch', actor: { login: COORDINATOR_BOT }, display_title: 'Start issue-87' }, 87))
assert.ok(!coordinatorRun({ event: 'issue_comment', actor: { login: 'stranger' } }, 87))
assert.ok(!coordinatorRun({ event: 'workflow_dispatch', actor: { login: COORDINATOR_BOT }, display_title: 'Start issue-88' }, 87))
assert.ok(!coordinatorRun({ event: 'workflow_dispatch', actor: { login: COORDINATOR_BOT }, display_title: 'Continue pr-87 try 1' }, 87))
assert.ok(!coordinatorRun({ event: 'issues', actor: { login: 'Erriccc' } }, 87), 'an opened issue does not follow through')
// Children the coordinator filed: bot-authored (so eligible) and opened during this run.
assert.ok(filedThisRun({ user: { login: COORDINATOR_BOT }, created_at: '2026-12-03T06:10:00Z' }, runStart))
assert.ok(!filedThisRun({ user: { login: COORDINATOR_BOT }, created_at: '2026-12-02T06:10:00Z' }, runStart))
assert.ok(!filedThisRun({ user: { login: 'Erriccc' }, created_at: '2026-12-03T06:10:00Z' }, runStart))
assert.equal(ineligible(issue(70, COORDINATOR_BOT), skip), null, 'a child is bot-authored, so it may run')
// A coordinator list of related issues still runs at most CAP per run.
const listed = coordinatorList(`${M}\nBuildable: ${Array.from({ length: 10 }, (_, i) => `#${200 + i}`).join(' ')}`)!
const related = listed.map((number) => ({ number, body: `${listed.filter((n) => n !== number).map((n) => `#${n}`).join(' ')} agent/src/x.ts` }))
const coordRuns = clusters(related, {}, [listed])
assert.deepEqual(coordRuns.flat().sort((a, b) => a - b), listed)
assert.ok(coordRuns.every((c) => c.length <= 3), `coordinator cluster sizes ${coordRuns.map((c) => c.length)}`)

// The workflow: "/agent each" fans out with no agent run; start dispatches come only from the loop App and are checked.
const wf = parseYaml(readFileSync(new URL('../../.github/workflows/issue-agent.yml', import.meta.url), 'utf8'))
const gate = String(wf.jobs.target.if)
assert.ok(!gate.includes("'github-actions[bot]'"), 'a branch GITHUB_TOKEN dispatch (github-actions[bot]) never starts a run')
assert.match(gate, /workflow_dispatch' && github\.event\.sender\.login == 'osborn-voice-native\[bot\]'/)
const run = wf.jobs.target.steps[0].run
assert.match(run, /\^\/agent\\ each/)
assert.match(run, /"\$MODE" = start/)
assert.ok(wf.on.workflow_dispatch.inputs.mode.options.includes('start'))
assert.equal(wf.jobs.fanout.permissions.issues, 'read', 'the planning job reads only')
assert.equal(wf.jobs.fanout.permissions.actions, 'read', 'the planning job sees live runs')
assert.match(wf.jobs['fanout-dispatch'].steps[1].run, /\.running/, 'live issues stay on the checklist with their run')
assert.ok(!JSON.stringify(wf.jobs.fanout).includes('create-github-app-token'), 'no App token where npm code runs')
// Coordinator follow-through: only after an owner /agent on an issue or a start, through the same plan and dispatch jobs.
assert.match(run, /coordinate=true/)
assert.match(run, /\[ "\$EVENT" = issue_comment \] && \[ "\$IS_PR" != true \] && echo "coordinate=true"/)
assert.deepEqual(wf.jobs.fanout.needs, ['target', 'agent'])
assert.match(String(wf.jobs.fanout.if), /needs\.target\.outputs\.coordinate == 'true'/)
const planRun = wf.jobs.fanout.steps.at(-1).run
assert.match(planRun, /--coordinator --run-id "\$RUN_ID"/)
assert.match(planRun, /\.quiet != true/, 'a refused coordinator comment plans nothing')
assert.match(wf.jobs.fanout.steps.at(-1).env.DISPATCH_CHILDREN, /vars\.AGENT_COORDINATOR_DISPATCH_CHILDREN \|\| 'true'/)
assert.match(String(wf.jobs['fanout-dispatch'].if), /!cancelled\(\) && needs\.fanout\.result == 'success'/, 'runs though agent was skipped on /agent each, never after a cancel')
assert.match(String(wf.jobs.fanout.if), /^!cancelled\(\)/, 'a cancelled run plans nothing')
// Depth: a coordinator's starts go out as attempt 2, and a start at attempt 2 never coordinates-and-dispatches again.
assert.match(run, /"\$ATTEMPT" =~ \^\[12\]\$/)
assert.match(run, /coordinate=%s.*"\$\(\[ "\$ATTEMPT" = 1 \] && echo true\)"/)
assert.match(wf.jobs['fanout-dispatch'].steps[1].run, /= coordinator \]; then from='the coordinator'; depth=2; else from='`\/agent each`'; depth=1; fi/)
assert.match(wf.jobs['fanout-dispatch'].steps[1].run, /-f attempt="\$depth"/)
assert.match(wf.jobs['fanout-dispatch'].steps[1].env.UMBRELLA, /needs\.fanout\.outputs\.umbrella/)
assert.match(wf.jobs.agent.steps.find((s: any) => s.id === 'claude').with.claude_args, /"Bash\(gh issue close:\*\)"/, 'the agent never closes an issue')
// Workflow-file changes: only /apply-workflows asks for the workflows permission, never the agent's workflow.
const apply = parseYaml(readFileSync(new URL('../../.github/workflows/apply-workflows.yml', import.meta.url), 'utf8'))
assert.match(String(apply.jobs.apply.if), /github\.event\.sender\.login == 'Erriccc'/)
assert.ok(JSON.stringify(apply).includes('"permission-workflows":"write"'))
assert.ok(!JSON.stringify(wf).includes('permission-workflows'))
// The owner text a cluster reads excludes a live call's marker comments (#993).
assert.match(readFileSync(new URL('../../scripts/issue-fanout.ts', import.meta.url), 'utf8'), /x\.user\?\.login === OWNER && !isLocalMarker\(x\)/)
console.log('issue-fanout ok')
