// Run: npx tsx agent/tests/issue-fanout.test.ts
// "/agent each" fan-out (scripts/issue-fanout.ts): which issues it asks for, which may run, and how related ones cluster.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse as parseYaml } from 'yaml'
import { isEach, requested, ineligible, clusters, paths, prGroups, HUB } from '../../scripts/issue-fanout.js'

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
assert.deepEqual(clusters(iss, { 5: 'owner: same as #6' }, [[7, 2]]), [[1, 2, 7], [3, 4], [5, 6]])
// A link many issues share (an epic) or a common path is a hub: it joins nothing.
const many = Array.from({ length: HUB + 1 }, (_, i) => ({ number: 10 + i, body: 'part of #99, see CLAUDE.md and agent/src/index.ts' }))
assert.deepEqual(clusters(many), many.map((i) => [i.number]))
assert.deepEqual(clusters(many.slice(0, 2)), [[10, 11]], 'two issues sharing a link do cluster')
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
assert.ok(!JSON.stringify(wf.jobs.fanout).includes('create-github-app-token'), 'no App token where npm code runs')
// Workflow-file changes: only /apply-workflows asks for the workflows permission, never the agent's workflow.
const apply = parseYaml(readFileSync(new URL('../../.github/workflows/apply-workflows.yml', import.meta.url), 'utf8'))
assert.match(String(apply.jobs.apply.if), /github\.event\.sender\.login == 'Erriccc'/)
assert.ok(JSON.stringify(apply).includes('"permission-workflows":"write"'))
assert.ok(!JSON.stringify(wf).includes('permission-workflows'))
console.log('issue-fanout ok')
