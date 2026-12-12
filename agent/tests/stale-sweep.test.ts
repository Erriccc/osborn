// Close? and stale agent PR rules of the Backlog ledger sweep (scripts/issue-sweep.ts planStale, backlog-ledger.yml stale-act).
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import {
  planStale, staleActionLines, humanTouch, staleMarker, readStaleMarker, checkStates, failingChecks, checksGreen,
  linkedIssue, linkedByMergedPrs, renderLedger, LEDGER_MARKER,
} from '../../scripts/issue-sweep.js'

const now = Date.parse('2026-12-03T00:00:00Z')
const APP = 'osborn-voice-native[bot]'
const H = (ch: string) => ch.repeat(40)
const ago = (h: number) => new Date(now - h * 36e5).toISOString()
const commit = (h: number, login = 'Erriccc') => ({ author: login ? { login } : null, commit: { committer: { date: ago(h) }, author: { name: 'x' } } })
const botRun = (h: number, extra: any = {}) => ({ event: 'workflow_dispatch', actor: APP, status: 'completed', created_at: ago(h + 1), updated_at: ago(h), ...extra })
const spr = (number: number, extra: any = {}) => ({
  number, title: `PR ${number}`, body: '', created_at: ago(100), draft: false, state: 'open', agent: true,
  headSha: H('a'), headRef: `auto/${number + 1000}-x`, conflict: false as boolean | null, behindBy: 0, green: false, failing: [] as string[],
  commits: [commit(48)], runs: [botRun(47)], continues: 0, reworks: 0, ...extra,
})
const plan = (prs: any[], o: any = {}) => planStale({ prs, now, owner: 'Erriccc', ...o })
const acts = (r: any) => r.actions.map((a: any) => [a.pr, a.action])
// The issue-agent run a dispatch started (its run-name), h hours ago.
const titled = (kind: string, n: number, h: number) => botRun(h, { title: `${kind} pr-${n} try 1` })
const ran50 = { runs: [botRun(47), titled('Rework', 50, 28)] }

// Conflict -> redo on fresh main, recorded in the marker.
const conflict = plan([spr(50, { conflict: true, reworks: 1 })])
assert.deepEqual(conflict.actions, [{ action: 'rework', pr: 50, sha: H('a'), attempt: 2 }])
assert.deepEqual(conflict.marker['50'], { sha: H('a'), sig: 'conflict', at: new Date(now).toISOString(), action: 'rework' })
assert.deepEqual(conflict.acted, [{ number: 50, title: 'PR 50', action: 'rework', sig: 'conflict' }])
assert.equal(staleActionLines(conflict.actions), `rework 50 ${H('a')} 2`)

// The merge-order note is rewritten as the queue moves: it never counts as PR activity.
const note = { user: { login: 'github-actions[bot]' }, body: '<!-- merge-order -->\n\n**Merge order: 1 of 3**', created_at: ago(90), updated_at: ago(1) }
assert.deepEqual(acts(plan([spr(70, { conflict: false, green: false, failing: ['tests'], headRef: 'auto/1070-x' })], { comments: { 70: [note], 1070: [] } })), [[70, 'restart']], 'a freshly edited merge note does not hide a 24h-idle PR')

// Head of the owner's queue (oldest non-draft, green) and behind main -> update-branch; a green PR behind but not the head waits on the merge.
const q = plan([spr(61, { green: true, behindBy: 3 }), spr(60, { green: true, behindBy: 3, created_at: ago(200) }), spr(59, { draft: true, green: true, created_at: ago(300) })])
assert.deepEqual(acts(q).sort(), [[60, 'update']], 'a green PR with nothing failing waits on the merge, only the queue head is updated')
assert.equal(q.marker['60'].sig, 'behind main')
assert.equal(plan([spr(60, { green: true, behindBy: 3, reworks: 2, continues: 5 })]).actions[0].attempt, 3, "an update carries its fallback rework's attempt")
assert.equal(plan([spr(61, { green: false })]).marker['61'].sig, 'no failure, no activity')
const owned = plan([spr(60, { green: true, behindBy: 3 }), { number: 40, title: 'owner PR', created_at: ago(500), draft: false, state: 'open', agent: false, green: true }])
assert.deepEqual(acts(owned), [], "an older green PR of the owner's heads the queue; the agent's green PR is not restarted")
assert.deepEqual(acts(plan([spr(60, { green: false, behindBy: 3 })])), [[60, 'restart']], 'red checks are never the queue head')
assert.deepEqual(acts(plan([spr(60, { green: null })])), [], 'unreadable checks: nothing is sent')
assert.deepEqual(acts(plan([spr(60, { green: true, behindBy: 0 })])), [], 'a green PR with nothing failing is never restarted')
// The sweep's own update-branch changes the head: the next sweep must not pay for a restart of the green PR.
const upd = plan([spr(60, { green: true, behindBy: 3 })])
assert.deepEqual(acts(upd), [[60, 'update']])
assert.deepEqual(plan([spr(60, { green: true, behindBy: 0, headSha: H('b'), runs: [] })], { marker: upd.marker }).actions, [], 'green queue head after an update: no paid restart')
assert.equal(plan([spr(62, { failing: ['agent-tests', 'build'] })]).marker['62'].sig, 'failing: agent-tests, build')

// No progress: same head and signature as the last dispatch -> no dispatch, listed with the reason.
const m50 = { 50: { sha: H('a'), sig: 'conflict', at: ago(30), action: 'rework' } }
const stuck = plan([spr(50, { conflict: true, ...ran50 })], { marker: m50 })
assert.deepEqual(stuck.actions, [])
assert.match(stuck.waiting[0].note, /no progress since the automatic rework .*same head aaaaaaa, conflict/)
assert.deepEqual(stuck.marker['50'], { ...m50[50], ran: true }, 'a stop keeps the record and marks its run seen')
// The stop holds once the run has aged out of the 3-day run list.
const later = plan([spr(50, { conflict: true, runs: [] })], { marker: stuck.marker })
assert.deepEqual(later.actions, [], 'a recorded run keeps the stop')
assert.equal(later.waiting[0].note, stuck.waiting[0].note)
const m52c = { 52: { sha: H('a'), sig: 'no failure, no activity', at: ago(30), action: 'restart' } }
const cont = plan([spr(52, { runs: [titled('Continue', 52, 28)] })], { marker: m52c })
assert.deepEqual([cont.actions, cont.marker['52'].ran], [[], true], 'a restart whose Continue run ran stops and is recorded')
assert.deepEqual(plan([spr(52, { runs: [] })], { marker: cont.marker }).actions, [], 'and stays stopped with no runs listed')
// A cancelled run did not run: dispatch again.
assert.deepEqual(acts(plan([spr(50, { conflict: true, runs: [botRun(47), titled('Rework', 50, 28)].map((r) => ({ ...r, conclusion: 'cancelled' })) })], { marker: m50 })), [[50, 'rework']], 'a cancelled run')
// A dispatch that started no run is sent once more, then listed.
const retry = plan([spr(50, { conflict: true })], { marker: m50 })
assert.equal(retry.marker['50'].notStarted, 1, 'the retry is counted')
const notStarted = plan([spr(50, { conflict: true, runs: [] })], { marker: { 50: { ...m50[50], notStarted: 1 } } })
assert.deepEqual(notStarted.actions, [])
assert.match(notStarted.waiting[0].note, /^dispatch did not start: .*same head aaaaaaa, conflict/)
assert.deepEqual(acts(plan([spr(50, { conflict: true, headSha: H('b'), runs: [] })], { marker: { 50: { ...m50[50], notStarted: 1 } } })), [[50, 'rework']], 'a new head clears it')
assert.equal(plan([spr(50, { conflict: true, headSha: H('b') })], { marker: m50 }).marker['50'].notStarted, undefined, 'a fresh dispatch counts nothing')
assert.deepEqual(acts(plan([spr(50, { conflict: true, headSha: H('b') })], { marker: m50 })), [[50, 'rework']], 'a new head is progress')
assert.deepEqual(acts(plan([spr(50)], { marker: m50 })), [[50, 'restart']], 'a different signature is progress')
const answered = plan([spr(50, { conflict: true })], { marker: m50, comments: { 1050: [{ user: { login: 'Erriccc' }, body: '/agent retry', created_at: ago(26) }] } })
assert.deepEqual(acts(answered), [[50, 'rework']], 'an owner /agent since the dispatch clears the stop')
const strangerAgent = plan([spr(50, { conflict: true, ...ran50 })], { marker: m50, comments: { 1050: [{ user: { login: 'stranger' }, body: '/agent go', created_at: ago(26) }] } })
assert.deepEqual(strangerAgent.actions, [], "only the owner's /agent clears it")
// A dispatch that never started a run (cancelled, failed) is no evidence of no progress: dispatch again.
assert.deepEqual(acts(plan([spr(50, { conflict: true })], { marker: m50 })), [[50, 'rework']], 'no run since the dispatch')
assert.deepEqual(acts(plan([spr(50, { conflict: true, runs: [botRun(47), titled('Rework', 50, 31)] })], { marker: m50 })), [[50, 'rework']], 'a run from before the dispatch')
assert.deepEqual(acts(plan([spr(50, { conflict: true, runs: [botRun(47), titled('Continue', 50, 28)] })], { marker: m50 })), [[50, 'rework']], 'a run of another kind')
const m52 = { 52: { sha: H('a'), sig: 'no failure, no activity', at: ago(30), action: 'restart' } }
assert.deepEqual(plan([spr(52, { runs: [titled('Continue', 52, 28)] })], { marker: m52 }).actions, [], 'a restart whose Continue run ran stops')
// A fresh start that hits the same signature as the PR it replaced stops too (its body link or the bot's close comment).
const viaBody = plan([spr(70, { conflict: true, body: 'Supersedes #50\nRefs #9' })], { marker: m50 })
assert.deepEqual(viaBody.actions, [])
assert.match(viaBody.waiting[0].note, /fresh start hit the same conflict as #50/)
const viaComment = plan([spr(71, { conflict: true })], { marker: m50, comments: { 50: [{ user: { login: APP }, body: 'Superseded by #71', created_at: ago(40) }] } })
assert.deepEqual([viaComment.actions.length, viaComment.waiting.length], [0, 1])
assert.equal(plan([spr(72, { conflict: true })], { marker: m50, comments: { 50: [{ user: { login: 'stranger' }, body: 'Superseded by #72', created_at: ago(40) }] } }).actions.length, 1, "a stranger's comment links nothing")
assert.deepEqual(acts(plan([spr(70, { body: 'Supersedes #50' })], { marker: m50 })), [[70, 'restart']], "a signature other than the predecessor's acts")

// A person touched it: never auto-act, listed.
const third = plan([spr(80, { conflict: true, commits: [commit(48), commit(47, 'stranger')] })])
assert.deepEqual(third.actions, [])
assert.match(third.waiting[0].note, /stale, left alone: a commit by stranger/)
const pushed = plan([spr(81, { runs: [botRun(47), { event: 'pull_request', actor: 'Erriccc', status: 'completed', created_at: ago(40), updated_at: ago(40) }] })])
assert.deepEqual(pushed.actions, [])
assert.match(pushed.waiting[0].note, /Erriccc pushed to it or changed it/)
assert.match(plan([spr(82, { commits: [commit(48, '')] })]).waiting[0].note, /left alone/, 'an author linked to no account counts as a person')
assert.equal(humanTouch({ commits: [commit(1)], runs: [botRun(1, { event: 'pull_request' }), botRun(1, { event: 'push', actor: 'github-actions[bot]' })], owner: 'Erriccc' }), null,
  'the agent commits as the owner and pushes as a bot: not a person')

// Under 24h of activity, a run in progress, an open question, or not an agent PR -> nothing.
assert.deepEqual(plan([spr(90, { conflict: true, commits: [commit(2)] })]).actions, [], 'a commit 2h ago')
assert.deepEqual(plan([spr(90, { conflict: true })], { comments: { 1090: [{ user: { login: APP }, body: 'progress', created_at: ago(30), updated_at: ago(3) }] } }).actions, [], "an edit to its issue's progress comment 3h ago")
assert.deepEqual(plan([spr(90, { conflict: true })], { comments: { 90: [{ user: { login: 'Erriccc' }, body: 'looks off', created_at: ago(5) }] } }).actions, [], 'a PR comment 5h ago')
assert.deepEqual(plan([spr(90, { conflict: true, runs: [botRun(30), { event: 'workflow_dispatch', actor: APP, status: 'queued', created_at: ago(30) }] })]).actions, [], 'a run in progress')
assert.deepEqual(plan([spr(90, { conflict: true, runs: [botRun(5)] })]).actions, [], 'a run finished 5h ago')
assert.deepEqual(plan([spr(90, { conflict: true, created_at: ago(3), commits: [], runs: [] })]).actions, [], 'opened 3h ago')
assert.deepEqual(plan([spr(90, { conflict: true })], { waiting: new Set([1090]) }).actions, [], 'an open owner question on its issue')
assert.deepEqual(plan([spr(90, { conflict: true })], { waiting: new Set([90]) }).actions, [], 'an open owner question on the PR')
assert.deepEqual(plan([spr(90, { conflict: true, agent: false })]).actions, [], "the owner's own PR")
assert.deepEqual(plan([spr(90, { conflict: null })]).actions, [], 'mergeability not computed yet')
assert.equal(plan([spr(90, { conflict: true, commits: [commit(25)] })]).actions.length, 1, 'just over 24h acts')

// Merged or closed PRs are skipped.
assert.deepEqual(plan([spr(91, { conflict: true, state: 'merged' }), spr(92, { conflict: true, state: 'closed' })]).actions, [])

// A merge-triggered run (act=false) dispatches nothing and keeps the marker as it was, but still lists stops.
const quiet = plan([spr(50, { conflict: true, headSha: H('b') }), spr(51, { conflict: true, runs: [titled('Rework', 51, 28)] })], { marker: { ...m50, 51: { ...m50[50] } }, act: false })
assert.deepEqual([quiet.actions, quiet.acted, quiet.marker], [[], [], { ...m50, 51: { ...m50[50] } }])
assert.equal(quiet.waiting.length, 1)
// Records of PRs that are gone drop after 30 days.
assert.deepEqual(Object.keys(plan([], { marker: { 1: { ...m50[50], at: ago(31 * 24) }, 2: { ...m50[50], at: ago(24) } } }).marker), ['2'])

// The marker survives the ledger body; a check name cannot end the comment; a bad record is ignored.
const mk = { 7: { sha: H('c'), sig: 'failing: a --> <b>', at: ago(1), action: 'restart' } }
assert.ok(!/[<>]/.test(staleMarker(mk).slice(4, -3)), 'no < or > inside the comment')
assert.deepEqual(readStaleMarker(`${LEDGER_MARKER}\n${staleMarker(mk)}\n\n## Waiting`), mk)
assert.deepEqual(readStaleMarker('<!-- stale-sweep {"7":{"sha":"x","sig":"s","at":"2026-01-01"}} -->'), {}, 'a bad sha is dropped')
assert.deepEqual(readStaleMarker('<!-- stale-sweep not json -->'), {})
const flags = { 7: { ...mk[7], ran: true, notStarted: 1 } }
assert.deepEqual(readStaleMarker(staleMarker(flags)), flags, 'ran and notStarted survive')
assert.deepEqual(readStaleMarker(staleMarker({ 7: { ...mk[7], ran: 'yes', notStarted: -2 } as any })), mk, 'a bad ran or notStarted is dropped')
assert.deepEqual(readStaleMarker(undefined as any), {})

// Checks: newest run per name plus statuses; the ruleset's required checks decide green when it names any.
const st = checkStates([{ id: 1, name: 'build', status: 'completed', conclusion: 'failure' }, { id: 2, name: 'build', status: 'completed', conclusion: 'success' },
  { id: 3, name: 'lint', status: 'completed', conclusion: 'failure' }, { id: 4, name: 'e2e', status: 'in_progress' }], [{ context: 'deploy', state: 'success' }])
assert.deepEqual(st, { build: 'pass', lint: 'fail', e2e: 'pending', deploy: 'pass' })
assert.deepEqual(failingChecks(st), ['lint'])
assert.equal(checksGreen(st, ['build', 'deploy']), true)
assert.equal(checksGreen(st, ['build', 'e2e']), false)
assert.equal(checksGreen(st), false)
assert.equal(linkedIssue({ head: { ref: 'feat/x' }, body: 'Refs #12' }), 12)
assert.equal(linkedIssue({ head: { ref: 'auto/34-y' }, body: 'Refs #12' }), 34)
assert.deepEqual(acts(plan([spr(90, { conflict: true, headRef: 'feat/x', body: 'Refs #7' })], { waiting: new Set([7]) })), [], 'the issue named in the body')

// Supersede: the sweep closes the PR it sent to rework once the agent's new PR names it; never one it did not rework.
const redo = (n: number, body: string, extra: any = {}) => spr(n, { body, headRef: 'auto/1050-redo', created_at: ago(1), commits: [], runs: [], ...extra })
const sup = plan([spr(50, { conflict: true, commits: [commit(2)], ...ran50 }), redo(73, 'Refs #1050\nSupersedes #50')], { marker: m50 })
assert.deepEqual(sup.actions, [{ action: 'supersede', pr: 50, sha: H('a'), attempt: 73 }])
assert.deepEqual(sup.acted, [{ number: 50, title: 'PR 50', action: 'supersede', sig: 'superseded by #73' }])
assert.equal(staleActionLines(sup.actions), `supersede 50 ${H('a')} 73`)
assert.deepEqual(sup.marker['50'], { ...m50[50], ran: true }, 'the rework record stays for the predecessor check')
const supPair = [spr(50, { conflict: true, ...ran50 }), redo(73, 'Supersedes #50')]
const supOf = (prs: any[], o: any = {}) => plan(prs, { marker: m50, ...o }).actions.filter((a: any) => a.action === 'supersede')
assert.equal(supOf(supPair).length, 1)
assert.deepEqual(plan(supPair).actions.map((a: any) => a.action), ['rework'], 'no rework record: nothing closed')
assert.deepEqual(plan(supPair, { marker: { 50: { ...m50[50], action: 'restart' } } }).actions.filter((a: any) => a.action === 'supersede'), [], 'a restart is not superseded')
assert.deepEqual(plan([supPair[0], { ...supPair[1], agent: false }], { marker: m50 }).actions.filter((a: any) => a.action === 'supersede'), [], "a person's PR cannot close an agent PR")
assert.deepEqual(plan([{ ...supPair[0], commits: [commit(2, 'stranger')] }, supPair[1]], { marker: m50 }).actions.filter((a: any) => a.action === 'supersede'), [], 'a PR a person pushed to is not closed')
assert.deepEqual(plan(supPair, { marker: m50, act: false }).actions, [], 'a merge-triggered run closes nothing')
// Only a rework the sweep dispatched and whose run opened the new PR, for the old PR's own issue.
const m60 = { 60: { sha: H('a'), sig: 'behind main', at: ago(30), action: 'update' } }
const pr60 = (runs: any[]) => spr(60, { green: true, behindBy: 3, headRef: 'auto/1060-x', commits: [commit(2)], runs })
const pr73 = redo(73, 'Supersedes #60', { headRef: 'auto/1060-redo' })
assert.deepEqual(supOf([pr60([botRun(47)]), pr73], { marker: m60 }), [], 'an update with no Rework run is not superseded')
assert.equal(supOf([pr60([titled('Rework', 60, 28)]), pr73], { marker: m60 }).length, 1, 'an update that fell back to rework is')
assert.deepEqual(supOf([{ ...supPair[0], runs: [botRun(47)] }, supPair[1]]), [], 'no Rework run after the dispatch')
assert.equal(supOf([{ ...supPair[0], runs: [] }, supPair[1]], { marker: { 50: { ...m50[50], ran: true } } }).length, 1, 'the sticky ran flag outlives the run list')
assert.deepEqual(supOf([{ ...supPair[0], runs: [titled('Rework', 50, 31)] }, supPair[1]]), [], 'a Rework run from before the dispatch')
assert.deepEqual(supOf([{ ...supPair[0], runs: [titled('Continue', 50, 28)] }, supPair[1]]), [], 'a Continue run is not a rework')
assert.deepEqual(supOf([supPair[0], { ...supPair[1], headRef: 'auto/1099-other' }]), [], 'a PR linked to a different issue')
assert.deepEqual(supOf([supPair[0], { ...supPair[1], headRef: 'feat/x', body: 'Supersedes #50' }]), [], 'a PR linked to no issue')
assert.deepEqual(supOf([supPair[0], { ...supPair[1], created_at: ago(31) }]), [], 'a PR opened before the rework dispatch')
assert.deepEqual(supOf([supPair[0], { ...supPair[1], body: 'This Supersedes #50 as well' }]), [], 'Supersedes not on its own line')
assert.deepEqual(supOf([supPair[0], { ...supPair[1], body: '' }], { comments: { 50: [{ user: { login: APP }, body: 'Superseded by #73', created_at: ago(2) }] } }), [],
  'a bot "Superseded by" comment alone closes nothing')
assert.deepEqual(supOf(supPair, { comments: { 1050: [{ user: { login: 'Erriccc' }, body: '/agent keep this one', created_at: ago(20) }] } }), [], 'the owner revived the old PR')
assert.equal(supOf(supPair, { comments: { 1050: [{ user: { login: 'Erriccc' }, body: '/agent earlier', created_at: ago(40) }] } }).length, 1, 'an owner /agent before the rework')

// Close?: exact links only (closingIssuesReferences or Refs), listed with the PR, never closed.
const issue = (number: number, title: string, extra: any = {}) => ({ number, title, created_at: ago(10), labels: [], ...extra })
const close = linkedByMergedPrs([issue(5, 'Five'), issue(6, 'Six'), issue(7, 'Seven'), issue(8, 'a PR', { pull_request: {} })],
  [{ number: 30, body: 'Refs #5, mentions #6 and Fixes the #7 thing', closing: [] }, { number: 31, body: '', closing: [5, 9] }, { number: 32, body: 'Refs #8' }])
assert.deepEqual(close, [{ number: 5, title: 'Five', prs: [{ pr: 30, how: 'refs' }, { pr: 31, how: 'closes' }] }], 'a bare mention, a closed issue and a PR are not candidates')
const md = renderLedger({ waiting: stuck.waiting, awaiting: [], leftovers: [], close, acted: conflict.acted, staleMarker: staleMarker(m50) }, [], 'https://github.com/o/r', new Date(now))
assert.ok(md.startsWith(`${LEDGER_MARKER}\n<!-- stale-sweep `))
assert.deepEqual(readStaleMarker(md), m50)
assert.match(md, /## Close\? \(1\)\n- \[#5\]\(https:\/\/github\.com\/o\/r\/issues\/5\) Five: refs in \[#30\]\(https:\/\/github\.com\/o\/r\/pull\/30\), closes in \[#31\]/)
assert.match(md, /## Stale PRs acted on this run \(1\)\n- \[#50\]\(https:\/\/github\.com\/o\/r\/pull\/50\) PR 50: sent to redo on fresh main \(conflict\)/)
assert.match(md, /## Waiting on you \(1\)\n- \[#50\]\(https:\/\/github\.com\/o\/r\/pull\/50\) PR 50: \*\*waiting on you\*\* \(since .*\)\n {2}> no progress since the automatic rework/)
assert.ok(!/@(?!​)/.test(md), 'no live @mention')
assert.deepEqual(renderLedger({ waiting: [], awaiting: [], leftovers: [] }, []).split('\n')[0], LEDGER_MARKER, 'an older ledger shape still renders')

// backlog-ledger.yml: the ledger closes no issue and closes a PR only on a supersede line; the stale-act step dispatches
// restart/rework, calls update-branch pinned to the sha, and reworks on any answer but 202.
// A pending proposal (until /apply-workflows moves it in) is the file under test.
const proposal = new URL('../../.github/workflow-proposals/backlog-ledger.yml', import.meta.url)
const yml = readFileSync(existsSync(proposal) ? proposal : new URL('../../.github/workflows/backlog-ledger.yml', import.meta.url), 'utf8')
assert.ok(!/gh issue close|state=closed|-X (PATCH|POST)/.test(yml), 'the ledger workflow closes no issue')
assert.deepEqual(yml.match(/gh pr close.*/g), ['gh pr close "$pr" --comment "Superseded by #$n" || failed=1'], 'one PR close, on a supersede line')
const lines = yml.split('\n')
const at0 = lines.findIndex((x) => x.includes('- name: Restart, rework, update, merge main into or close agent PRs'))
const r0 = lines.findIndex((x, i) => i > at0 && /^ {8}run: \|$/.test(x))
assert.ok(at0 > 0 && r0 > at0)
const body: string[] = []
for (let i = r0 + 1; i < lines.length && (lines[i] === '' || lines[i].startsWith('          ')); i++) body.push(lines[i].slice(10))
const actScript = body.join('\n')
const runAct = (stale: string, code = '202', head = H('d'), script = actScript) => {
  const dir = mkdtempSync(`${tmpdir()}/stale-act-`)
  const log = `${dir}/log`
  const stub = `gh() { printf '%s\\n' "$*" >> "$LOG"; if [ "$1" = api ]; then echo "HTTP/2.0 $CODE X"; [ "$CODE" = 202 ]; elif [ "$2" = view ]; then echo "$HEAD"; fi; }\n`
  let ok = true
  try { execFileSync('bash', ['-c', stub + script], { env: { ...process.env, STALE: stale, CODE: code, HEAD: head, LOG: log, GH_REPO: 'o/r', DEFAULT_BRANCH: 'main', RUNNER_TEMP: dir }, encoding: 'utf8' }) } catch { ok = false }
  let out = ''
  try { out = readFileSync(log, 'utf8') } catch {}
  return { ok, calls: out.trim().split('\n').filter(Boolean) }
}
const sha = H('d')
assert.deepEqual(runAct(`restart 5 ${sha} 2\nrework 6 ${sha} 1`), { ok: true, calls: [
  `workflow run issue-agent.yml --ref main -f mode=continue -f pr=5 -f sha=${sha} -f attempt=2 -f reason=Restart: no commits, comments or runs for 24h`,
  `workflow run issue-agent.yml --ref main -f mode=rework -f pr=6 -f sha=${sha} -f attempt=1 -f reason=Conflicts with main: redo on fresh main`] })
assert.deepEqual(runAct(`update 7 ${sha} 1`), { ok: true, calls: [`api -X PUT repos/o/r/pulls/7/update-branch -f expected_head_sha=${sha} --include`] }, '202: updated, nothing else')
for (const code of ['422', '403', '500']) {
  const r = runAct(`update 7 ${sha} 3`, code)
  assert.equal(r.calls.length, 2, `${code}: update then rework`)
  assert.equal(r.calls[1], `workflow run issue-agent.yml --ref main -f mode=rework -f pr=7 -f sha=${sha} -f attempt=3 -f reason=Could not update from main (HTTP ${code}): redo on fresh main`)
}
const view = 'pr view 50 --json headRefOid -q .headRefOid'
assert.deepEqual(runAct(`supersede 50 ${sha} 173`), { ok: true, calls: [view, 'pr close 50 --comment Superseded by #173'] })
assert.deepEqual(runAct(`supersede 50 ${sha} 173`, '202', H('e')), { ok: true, calls: [view] }, 'a moved head is left open')
const bad = runAct(`restart 5 notasha 1\nrestart 5; ${sha} 1\nclose 5 ${sha} 1`)
assert.deepEqual([bad.ok, bad.calls], [false, []], 'a malformed or unknown line dispatches nothing and fails the job')

// #1009: the stale-act step also takes the CI decisions (retry, rerun, wrapup) in the same line format.
{
  const go = (stale: string) => runAct(stale, '202', H('d'))
  const retry = go(`retry 5 ${sha} 2 123 typecheck`)
  assert.equal(retry.ok, true)
  assert.ok(retry.calls.includes('run view 123 --log-failed'), 'the failed log is read')
  assert.ok(retry.calls.some((c) => c.startsWith(`workflow run issue-agent.yml --ref main -f mode=ci-retry -f pr=5 -f sha=${sha} -f attempt=2 -f reason=Failed workflow: typecheck`)), 'a retry dispatches ci-retry with the sanitized reason')
  assert.deepEqual(go(`wrapup 5 ${sha} 1`), { ok: true, calls: [`workflow run issue-agent.yml --ref main -f mode=wrapup -f pr=5 -f sha=${sha} -f attempt=1 -f reason=Checks green on ${sha.slice(0, 7)}`] }, 'a green head gets one wrap-up run')
  assert.deepEqual(go(`rerun 5 ${sha} 1 456 agent-tests`).calls, ['run rerun 456 --failed'], 'a rate-limited run reruns only its failed jobs')
  for (const bad of [`retry 5 ${sha} 1 12x typecheck`, `retry 5 ${sha} 1 123 type;check`, `rerun 5 ${sha} 1 abc`]) {
    const b = go(bad)
    assert.deepEqual([b.ok, b.calls.filter((c) => c.startsWith('workflow run') || c.startsWith('run rerun'))], [false, []], `a malformed CI line dispatches nothing: ${bad}`)
  }
}

// issue-agent.yml accepts the rework dispatch and names it, so the sweep can count it.
const agentYml = readFileSync(new URL('../../.github/workflows/issue-agent.yml', import.meta.url), 'utf8')
assert.match(agentYml, /options: \[ci-retry, continue, rework(, merge-main)?(, start)?(, wrapup)?\]/)
assert.match(agentYml, /inputs\.mode == 'rework' && 'Rework'/)
assert.match(agentYml, /continue\|rework\) tries=/)
assert.deepEqual(agentYml.match(/^.*gh pr close.*$/gm), ['            --disallowedTools "Bash(gh pr merge:*)" "Bash(gh pr close:*)" "Bash(git push origin main:*)"'],
  'the agent cannot close PRs, even under auto mode; the sweep closes a superseded one')
// A rework opens a new PR: the before-head and ci-dispatch pick the auto/<issue>- PR other than the old one, so its
// checks start and the continue job decides on (and dispatches to) the new PR.
const selects = agentYml.match(/--jq "map\(select\(.*$/gm) ?? []
assert.equal(selects.length, 2, 'the before step and ci-dispatch select the PR')
for (const s of selects) {
  assert.ok(s.includes('if ${PR_NUMBER:-0} > 0 and \\"$MODE\\" != \\"rework\\" then .number == ${PR_NUMBER:-0}'), 'a rework does not pin the old PR')
  assert.ok(s.includes('(.headRefName | startswith(\\"auto/${ISSUE_NUMBER}-\\")) and .number != ${PR_NUMBER:-0} end'), 'a rework picks the new auto/<issue>- PR, never the old one')
}
assert.equal(agentYml.match(/^ {10}MODE: \$\{\{ inputs\.mode \}\}$/gm)?.length, 4, 'target, before, fallback-dispatch and ci-dispatch read the dispatch mode')

// #1009: the applied workflow has a case for every action planCi emits by default, or its `*)` branch fails the job; `wrapup` is emitted only
// where OSBORN_SWEEP_WRAPUP=on, so whichever file sets it (the proposal until /apply-workflows) must handle it.
const applied = readFileSync(new URL('../../.github/workflows/backlog-ledger.yml', import.meta.url), 'utf8')
for (const a of ['retry', 'rerun']) assert.match(applied, new RegExp('^ +' + a + '\\)', 'm'), 'the applied backlog-ledger.yml handles ' + a)
for (const f of [applied, yml]) if (/OSBORN_SWEEP_WRAPUP/.test(f)) assert.match(f, /^ +wrapup\)/m, 'a workflow that turns the sweep wrap-up on handles it')
if (existsSync(proposal)) assert.match(yml, /OSBORN_SWEEP_WRAPUP: 'on'/, 'the proposal turns the sweep wrap-up on')
console.log('stale-sweep ok')
