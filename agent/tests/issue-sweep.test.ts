import assert from 'node:assert/strict'
import { parseClaim } from '../src/claim.js'
import { sweep, render, refs, ledger, renderLedger, refsOnly, notDone, findLedger, writeLedger, mergeOrder, isAgentPr, planNotes, writeNotes, ciState, signedOff, MERGE_MARKER, quote, groupComments, openQuestion, continueDecision, ciPending, ownerCommentsToHandle, LEDGER_MARKER, LEDGER_TITLE,
  linkedByMergedPrs, proofPosted, PROOF_MARKER, isNotice, decidedByDocs, mergeNow, closeNow, overlappingPrs, relatedOf, relatedLine, epicOf, mergeItems, prLeftovers, agentRunLive } from '../../scripts/issue-sweep.js'

const now = Date.parse('2026-11-24T00:00:00Z')
const d = (n: number) => new Date(now - n * 864e5).toISOString()
const issue = (number: number, title: string, age: number, extra: any = {}) =>
  ({ number, title, created_at: d(age), updated_at: d(extra.idle ?? age), comments: 0, labels: [], ...extra })
const issues = [
  issue(1, 'Rooms list unrecognisable on mobile', 1),
  issue(2, 'Rooms list unrecognisable on mobile view', 3),
  issue(3, 'Steward gate bypass', 40, { comments: 1, labels: [{ name: 'q:claimed' }] }),
  issue(4, 'Parked thing', 10),
  issue(5, 'Cloud say hangs', 8, { labels: [{ name: 'bug' }] }),
]
const comments = { 3: [{ body: 'claim: loop s1 2026-11-23T00:00:00Z' }, { body: 'claim: loop s1 2026-11-23T12:00:00Z' }] }
const r = sweep({ issues, prs: [{ number: 9, title: 'fix #5', body: '' }], comments, config: { parked: [4] }, now })
assert.equal(r.total, 4)
assert.equal(r.excluded, 1)
assert.deepEqual(r.buckets, { 'under 2d': 1, '2-7d': 1, '7-30d': 1, 'over 30d': 1 })
assert.deepEqual(r.closeCandidates, [{ number: 5, pr: 9 }])
assert.deepEqual(r.duplicates, [[1, 2]])
assert.deepEqual(r.expiredClaims, [{ number: 3, agent: 'loop', expiry: '2026-11-23T12:00:00Z' }])
assert.deepEqual(r.unclaimed, [1, 2, 5]) // a merged PR that mentioned #5 is not a claim
assert.deepEqual(r.claimable, [2, 5])
assert.deepEqual(r.stale7d, [3, 5])
assert.deepEqual(r.unlabelled, [1, 2])
assert.match(render(r), /#5 \(PR #9\)/)
const open2 = sweep({ issues, prs: [], openPrs: [{ number: 10, title: 'wip #2', body: '' }], comments, config: { parked: [4] }, now })
assert.deepEqual(open2.unclaimed, [1, 5])
assert.deepEqual(open2.claimable, [5])
assert.deepEqual(refs('#222 x #1e293b Erriccc/other#10 #10 closes #11'), [222, 10, 11])
assert.deepEqual(refs('see #10'), [10])
assert.deepEqual(refs('color #1e293b and Erriccc/other#10'), [])
assert.equal(parseClaim('claim: a s 2026-11-25T00:00:00Z.')!.ms, Date.parse('2026-11-25T00:00:00Z'))
assert.equal(parseClaim('claim: a s 2026-11-25T00:00:00+02:00')!.ms, Date.parse('2026-11-25T00:00:00+02:00'))
assert.ok(Number.isNaN(parseClaim('claim: a s 2026-11-25T00:00:00')!.ms))
assert.ok(Number.isNaN(parseClaim('claim: a s soon')!.ms))
const bad = sweep({ issues: [issue(7, 'x', 3, { labels: [{ name: 'q:claimed' }] }), issue(8, 'n', 30, { labels: [{ name: 'follow-through' }] })], prs: [], openPrs: [{ number: 99, title: 'wip #7', body: '' }], comments: { 7: [{ body: 'claim: a s 2026-12-01T00:00:00' }] }, now })
assert.deepEqual(bad.expiredClaims, [{ number: 7, agent: 'a', reason: 'bad expiry' }])
assert.deepEqual(bad.unclaimed, [])
assert.deepEqual(bad.stale7d, [])
const net = [issue(20, 'a', 3, { labels: [{ name: 'q:claimed' }] }), issue(21, 'b', 3, { labels: [{ name: 'q:claimed' }] }), issue(22, 'c', 3, { labels: [{ name: 'q:claimed' }] })]
assert.ok(!sweep({ issues: [issue(3, 'g', 3)], prs: [], openPrs: [{ number: 9, head: { ref: 'auto/3-x' }, title: '', body: '' }], now }).unclaimed.includes(3))
assert.deepEqual(sweep({ issues: net, prs: [], openPrs: [{ number: 98, title: 'fix #21', body: '' }], branches: ['auto/20-x', 'auto/2-y', 'main'], closedRefs: ['auto/20-x'], now }).expiredClaims.map((c) => c.number), [20, 22])
assert.deepEqual(sweep({ issues: net, prs: [], openPrs: [{ number: 98, title: 'fix #21', body: '' }], branches: ['auto/20-x', 'auto/2-y', 'main'], now }).expiredClaims, [{ number: 22, reason: 'no claim comment' }])
const old = sweep({ issues: [issue(40, 'e', 3, { labels: [{ name: 'q:claimed' }] }), issue(41, 'f', 3, { labels: [{ name: 'q:claimed' }] })], prs: [], openPrs: [{ number: 97, title: 'fix #41', body: '' }], branches: ['auto/40-fix'], comments: { 40: [{ body: 'claim: local s 2026-11-20T00:00:00Z' }], 41: [{ body: 'claim: local s 2026-11-20T00:00:00Z' }] }, now })
assert.deepEqual(old.expiredClaims, [], 'an expired comment claim is not listed while a network branch or open PR holds the issue')
const dup = sweep({ issues: [issue(11, 'alpha beta gamma', 1), issue(12, 'beta gamma delta', 1), issue(13, 'gamma delta epsilon', 1), issue(14, 'Voice', 1), issue(15, 'Voice', 1)], prs: [], now, dupThreshold: 0.3 })
assert.deepEqual(dup.duplicates, [[11, 12], [12, 13]])

// Backlog ledger
const c = (login: string, body: string, at: number) => ({ user: { login }, body, created_at: d(at) })
const items = [
  issue(20, 'Asked, unanswered', 5),
  issue(21, 'Asked, owner replied', 6),
  issue(22, 'Labelled only', 9, { labels: [{ name: 'needs:founder' }] }),
  issue(23, 'Has leftovers', 4),
  { ...issue(24, 'Agent PR', 2), pull_request: {} },
  issue(25, 'Backlog ledger', 1),
  { ...issue(26, 'Older', 8), pull_request: {} },
]
const lcomments = {
  20: [c('github-actions[bot]', 'Question for owner: ping @someone <b>now</b>?\nmore', 3)],
  21: [c('github-actions[bot]', 'Question for owner: x?', 4), c('Erriccc', 'answer', 3)],
  23: [c('github-actions[bot]', 'Not done:\n- [ ] old item', 3), c('github-actions[bot]', 'PR #30\nNot done:\n- [x] shipped\n- [ ] add tests\n- [ ] Live check', 2)],
  24: [c('github-actions[bot]', 'Question for owner: merge?', 1)],
  26: [c('stranger', 'Question for owner: spam?', 1)],
}
const l = ledger({ items, openPrs: [{ number: 24, title: 'Agent PR', draft: true, created_at: d(2) }, { number: 26, title: 'Older', draft: false, created_at: d(8) }], mergedPrs: [{ number: 30, body: 'Refs #23', merged_at: d(2) }, { number: 31, body: 'Fixes #20', merged_at: d(2) }], comments: lcomments, skip: [25] })
assert.deepEqual(l.waiting.map((w) => w.number), [22, 20, 24], 'oldest first; an owner reply clears a question; needs:founder counts; a non-bot question does not; the ledger skips itself')
assert.equal(l.waiting[1].question, 'ping @​someone &lt;b&gt;now&lt;/b&gt;?')
assert.deepEqual(l.order.map((p) => [p.number, p.draft]), [[26, false], [24, true]])
assert.deepEqual(l.leftovers, [{ number: 23, title: 'Has leftovers', prs: [30], items: ['add tests', 'Live check'], openPr: null }], 'newest Not done comment, unticked lines, Refs only')
// #946: an owner answer on a linked issue or PR retires the question; a "(chosen)" design doc decides; stop notices list apart.
{
  const its = [issue(40, 'Asked here', 6), issue(41, 'Answered here', 5), issue(42, 'Unlinked answer', 4), issue(43, 'Asked, doc chose', 5), issue(44, 'Stopped', 3)]
  const cm = {
    40: [c('github-actions[bot]', 'Question for owner: which one?', 4)],
    41: [c('Erriccc', '/agent use the second, answers #40', 2)],
    42: [c('github-actions[bot]', 'Question for owner: which?', 4)],
    43: [c('github-actions[bot]', 'Question for owner: format?', 4)],
    44: [c('github-actions[bot]', 'Question for owner: automatic continuing stopped (x).\n\n<!-- agent-continue:stop -->', 2)],
    45: [c('Erriccc', 'wrong place', 1)],
  }
  const lk = ledger({ items: its, comments: cm, decided: decidedByDocs(['Other options for #99.\n\nDesign pass for #43.\n| (d) Hybrid (chosen) |']) })
  assert.deepEqual(lk.waiting.map((w) => w.number), [42], 'answered on a linked issue and decided by a doc are retired; an unlinked comment is not an answer')
  assert.deepEqual([...lk.retired].sort(), [40, 43], 'retired ones stay known so the stale sweep skips them')
  assert.deepEqual(lk.notices.map((w) => w.number), [44], 'a workflow stop notice is its own list')
  assert.equal(isNotice(cm[44][0]), true)
  assert.equal(isNotice(cm[40][0]), false)
  assert.match(renderLedger({ ...lk, order: [], leftovers: [] }, [], 'https://github.com/o/r', new Date(now)), /## Workflow notices \(1\)/)
  // The ledger issue, a coordinator comment and a doc block without "(chosen)" retire nothing.
  const bad = ledger({ items: [issue(40, 'Asked', 6), issue(41, 'Child', 5), issue(50, 'Ledger', 5)], skip: [50], comments: { 40: [cm[40][0]], 50: [c('Erriccc', 'see #40', 1)], 41: [c('github-actions[bot]', 'Children: #40', 2), c('Erriccc', 'ok', 1)] }, decided: decidedByDocs(['Pick for #40.\n\n(d) Hybrid (chosen) for #43']) })
  assert.deepEqual(bad.waiting.map((w) => w.number), [40], 'ledger issue, bot lists and other doc blocks are not answers')
  // A child saying "Part of #40" and a bot-written body naming #40 do not answer it; the answering item must name the question's issue.
  const kids = ledger({ items: [issue(40, 'Asked', 6), { ...issue(41, 'Child', 5), user: { login: 'Erriccc' }, body: 'Part of #40' }, { ...issue(46, 'Bot body', 5), user: { login: 'github-actions[bot]' }, body: 'Answers #40' }], comments: { 40: [cm[40][0]], 41: [c('Erriccc', 'ok', 1)], 46: [c('Erriccc', 'ok', 1)] } })
  assert.deepEqual(kids.waiting.map((w) => w.number), [40], 'Part of and bot-written bodies are not links')
  const neg = ledger({ items: [issue(40, 'Asked', 6), issue(41, 'A', 5), issue(42, 'B', 5)], comments: { 40: [cm[40][0]], 41: [c('Erriccc', 'not decided yet on #40', 1)], 42: [c('Erriccc', 'this resolves the crash; #40 is separate', 1)] } })
  assert.deepEqual(neg.waiting.map((w) => w.number), [40], 'a negated or split sentence is not an answer')
  const later = ledger({ items: its.slice(0, 2).map((i, k) => (k === 1 ? { ...i, user: { login: 'Erriccc' }, body: 'Answers #40' } : i)), comments: { 40: [c('Erriccc', 'old answer', 5), ...cm[40]], 41: [c('Erriccc', 'before the question', 5)] } })
  assert.deepEqual(later.waiting.map((w) => w.number), [40], 'an owner comment older than the question answers nothing')
}
assert.deepEqual(refsOnly('Refs #5, fixes #6, refs: #7'), [5, 7])
assert.deepEqual(notDone('- [ ] before\nNot done\n- [ ] a\n* [ ] b\n- [x] c'), ['a', 'b'])
// Not done ends at the Verify after deploy list, an owner question or the next heading (the hand-off split).
assert.deepEqual(notDone('Not done:\n- [ ] a\nVerify after deploy:\n- [ ] Live check: /x | | y\n- [ ] Verify: tap -> rings'), ['a'])
assert.deepEqual(notDone('Not done: nothing\n\nVerify after deploy:\n- [ ] Live check: /x | | y'), [], 'only live proof left: nothing to continue')
assert.deepEqual(notDone('**Not done**\n- [ ] a\n**Verify after deploy**\n- [ ] v'), ['a'], 'bold or heading markup still ends it')
assert.deepEqual(notDone('Not done\n- [ ] a\n### Verify after deploy\n- [ ] v'), ['a'])
assert.deepEqual(notDone('Not done\n- [ ] Verify after deploy fails on iPad'), ['Verify after deploy fails on iPad'], 'an item that mentions it is still an item')
assert.deepEqual(notDone('Not done\n- [ ] a\nQuestion for owner: which?\n- [ ] q'), ['a'])
assert.deepEqual(notDone('## Not done\n- [ ] a\n## Tested\n- [ ] t'), ['a'], 'a heading line that holds Not done itself does not end it')
// #1105: anchored on a header line, not the first text occurrence.
assert.deepEqual(notDone('Open findings stay in Not done until fixed.\n- [ ] unrelated\n\nNot done:\n- [ ] real'), ['real'], 'a prose mention is not the header')
assert.deepEqual(notDone('Question for owner: which?\nNot done:\n- [ ] a'), ['a'], 'a question before the header does not truncate')
assert.deepEqual(notDone('Not done:\nQuestion for owner: which?\n- [ ] a\n- [ ] b'), ['a', 'b'], 'a question right after the header is skipped')
assert.deepEqual(notDone('Not done (carried from merged PR #5)\n- [ ] c'), ['c'], 'a carried header counts')
assert.deepEqual(notDone('Tested the Not done parser\n- [ ] no'), [], 'a line that only starts with the words is not a header')
assert.deepEqual(prLeftovers({ number: 9, body: '' }, { 9: [c('github-actions[bot]', 'Not done:\n- [ ] shown\n<!-- - [ ] hidden -->', 1)] }), ['shown'], 'hidden comments in a hand-off leak nothing')
assert.deepEqual(refsOnly('Closes on proof: #8\nRefs #9\nFixes #10'), [8, 9])
const md = renderLedger(l, [[1, 2]], 'https://github.com/o/r', new Date(now))
assert.ok(md.startsWith(LEDGER_MARKER))
assert.match(md, /## Waiting on you \(3\)/)
assert.match(md, /## Merge next \(2\)\n\n.*\n\n1\. \[#26\]/)
assert.match(md, /\[#24\]\(https:\/\/github\.com\/o\/r\/pull\/24\) Agent PR: \*\*waiting on you\*\* \(draft\)/)
assert.match(md, /Merged with Refs: \[#30\]/)
assert.match(md, /## Likely duplicates \(1\)\n- \[#1\]/)
assert.ok(!/@(?!​)/.test(md), 'no live @mention')

// Close?: an open issue whose newest bot comment is the coordinator's proof, with no owner comment after it, is listed
// as "proof posted" (never closed); a merged-PR link and a proof on one issue make one entry.
{
  const APPL = 'osborn-voice-native[bot]'
  const proof = (login: string, at: number, body = `${PROOF_MARKER}\nMerged in #30: done-when met.\nReady to close: owner closes.`) => c(login, body, at)
  const pc = {
    40: [proof(APPL, 3)],
    41: [proof(APPL, 3), c('Erriccc', 'not yet: the iPad case still fails', 2)],
    42: [proof(APPL, 3), c(APPL, 'Started work on this issue.', 2)],
    43: [proof('stranger', 3)],
    44: [proof(APPL, 3), c('github-actions[bot]', 'Issue agent result (run x):\n\ndone', 2)],
    45: [proof(APPL, 3)],
    46: [c(APPL, `quoted: ${PROOF_MARKER}`, 3)],
    47: [c('Erriccc', 'earlier', 4), proof('github-actions[bot]', 3)],
  }
  assert.ok(proofPosted(pc[40]))
  assert.equal(proofPosted(pc[41]), null, 'a later owner comment is an objection')
  assert.equal(proofPosted(pc[42]), null, 'a newer bot comment replaces it')
  assert.equal(proofPosted(pc[43]), null, "a stranger's marker is not proof")
  assert.ok(proofPosted(pc[44]), "the workflow's result comment does not hide it")
  assert.equal(proofPosted(pc[46]), null, 'the marker must open the comment')
  assert.ok(proofPosted(pc[47]), 'an owner comment before it is no objection')
  const open = [40, 41, 42, 43, 44, 46, 47].map((n) => issue(n, `Issue ${n}`, 5)).concat([{ ...issue(45, 'a PR', 5), pull_request: {} }])
  const close = linkedByMergedPrs(open, [{ number: 30, body: 'Refs #44', closing: [] }], pc)
  assert.deepEqual(close, [
    { number: 40, title: 'Issue 40', prs: [], proof: true },
    { number: 44, title: 'Issue 44', prs: [{ pr: 30, how: 'refs' }], proof: true },
    { number: 47, title: 'Issue 47', prs: [], proof: true },
  ])
  assert.deepEqual(linkedByMergedPrs(open, [{ number: 30, body: 'Refs #41', closing: [] }]), [{ number: 41, title: 'Issue 41', prs: [{ pr: 30, how: 'refs' }] }], 'no comments: the PR rule alone, unchanged')
  const cmd = renderLedger({ waiting: [], awaiting: [], leftovers: [], close }, [], 'https://github.com/o/r', new Date(now))
  assert.match(cmd, /## Close\? \(3\)\n- \[#40\]\(https:\/\/github\.com\/o\/r\/issues\/40\) Issue 40: proof posted\n- \[#44\]\([^)]*\) Issue 44: refs in \[#30\]\([^)]*\), proof posted/)
}

// One ledger issue: a stranger's look-alike is ignored, the lowest of ours wins, a found one is edited, never a second created.
const by = (number: number, login: string, title: string, body = '') => ({ number, title, body, user: { login } })
assert.equal(findLedger([by(3, 'stranger', LEDGER_TITLE), by(9, 'github-actions[bot]', 'x', LEDGER_MARKER), by(7, 'Erriccc', LEDGER_TITLE)])?.number, 7)
assert.equal(findLedger([by(3, 'stranger', LEDGER_TITLE, LEDGER_MARKER)]), undefined)
const calls: any[] = []
const send = (m: string, path: string, b: any) => { calls.push([m, path, b.title ?? null]); return { number: 99 } }
assert.equal(writeLedger({ number: 7 }, 'b', send), 'Updated #7')
assert.equal(writeLedger(undefined, 'b', send), 'Created #99')
assert.equal(writeLedger({ number: 7, body: 'x\n\nRefreshed 2026-12-08T10:00Z by the backlog-ledger workflow (a)' }, 'x\n\nRefreshed 2026-12-08T10:05Z by the backlog-ledger workflow (a)', send), 'Unchanged #7', 'only the timestamp moved: no write')
assert.deepEqual(calls.map((x) => [x[0], x[2]]), [['PATCH', null], ['POST', LEDGER_TITLE]])
assert.match(calls[0][1], /\/issues\/7$/)

// Quoted text cannot form links, images or code spans.
assert.equal(quote('![x](http://e) `c` \\[y]'), '\\!\\[x\\](http://e) \\`c\\` \\\\\\[y\\]')
// One repo-wide comment fetch, grouped by issue_url (PR comments too; review comments have no issue_url).
const g = groupComments([
  { issue_url: 'https://api.github.com/repos/o/r/issues/4', body: 'a' },
  { issue_url: 'https://api.github.com/repos/o/r/issues/12', body: 'b' },
  { issue_url: 'https://api.github.com/repos/o/r/issues/4', body: 'c' },
  { body: 'no url' },
])
assert.deepEqual(Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v.map((c) => c.body)])), { 4: ['a', 'c'], 12: ['b'] })
// Auto-continue: openQuestion is #710's rule, shared with the ledger.
assert.equal(openQuestion(lcomments[20])?.body.startsWith('Question for owner:'), true)
assert.equal(openQuestion(lcomments[21]), null, 'an owner reply clears it')
const at = (h: number) => new Date(now - h * 36e5).toISOString()
const cc = (login: string, body: string, created: number, updated = created) => ({ user: { login }, body, created_at: at(created), updated_at: at(updated) })
const BOTL = 'github-actions[bot]'
const prevHand = cc(BOTL, 'PR #40\nNot done:\n- [ ] wire the API\n- [ ] tests\nLeft off at: API', 5, 4)
const curHand = (body = 'PR #40\nNot done:\n- [ ] tests\nLeft off at: tests for the API') => cc(BOTL, body, 2, 1)
const base = { comments: [cc('Erriccc', '/agent go', 6), prevHand, curHand()], trigger: 'owner', moved: true, runStartedAt: at(3), continueRuns: [] as string[] }
// A question edited into a comment later: an owner comment from before the edit does not answer it.
const editedQ = cc(BOTL, 'Question for owner: which API?', 5.8, 2.5)
assert.equal(openQuestion([editedQ, cc('Erriccc', 'thanks', 4)]), editedQ, 'owner comment before the edit leaves it open')
assert.equal(continueDecision({ ...base, comments: [...base.comments, editedQ, cc('Erriccc', 'thanks', 4)] }).reason, 'a question for the owner is open')
assert.equal(openQuestion([editedQ, cc('Erriccc', 'use v2', 2)]), null, 'owner comment after the edit answers it')
assert.deepEqual(continueDecision(base), { action: 'dispatch', attempt: 1 }, 'continue: hand-off with Not done and Left off at, progress, no question')
assert.deepEqual(continueDecision({ ...base, trigger: 'continue', continueRuns: [at(2.5)] }), { action: 'dispatch', attempt: 2 }, 'a continuation continues and counts itself')
assert.deepEqual(continueDecision({ ...base, trigger: 'rework' }), { action: 'dispatch', attempt: 1 }, "the sweep's rework continues on its new PR")
assert.equal(continueDecision({ ...base, trigger: 'rework', comments: [base.comments[0], prevHand] }).action, 'stop', 'a rework with no hand-off is a posted stop')
assert.equal(continueDecision({ ...base, trigger: 'ci-retry' }).action, 'skip', 'a CI fix run never continues')
assert.equal(continueDecision({ ...base, comments: [...base.comments, cc(BOTL, 'Issue agent result (run x):\nNot done:\n- [ ] other\nLeft off at: y', 0.5)] }).action, 'dispatch', 'the result comment is not the hand-off')
// #987: a result repeating the hand-off's list does not become `prev` (moved:false still dispatches against the older hand-off).
assert.equal(continueDecision({ ...base, moved: false, comments: [...base.comments, cc(BOTL, 'Issue agent result (run x):\nNot done:\n- [ ] tests\nLeft off at: y', 0.5)] }).action, 'dispatch', 'a repeating result is not prev')
// #987: no fresh hand-off comment: a fresh result comment with Not done is the hand-off.
assert.deepEqual(continueDecision({ ...base, comments: [cc('Erriccc', '/agent go', 6), cc(BOTL, 'Issue agent result\nNot done:\n- [ ] tests', 2, 1)] }), { action: 'dispatch', attempt: 1 }, 'result-only hand-off')
assert.equal(continueDecision({ ...base, comments: [cc('Erriccc', '/agent go', 6)] }).reason, 'this run left no hand-off')
// Stop on an owner question (bot question with no later owner comment, or needs:founder).
assert.equal(continueDecision({ ...base, comments: [...base.comments.slice(0, 2), curHand('Question for owner: which plan?\nNot done:\n- [ ] tests\nLeft off at: x')] }).action, 'stop', 'an open question stops with a posted reason')
assert.equal(continueDecision({ ...base, comments: [...base.comments, cc(BOTL, 'Question for owner: automatic continuing stopped (no progress: Not done is unchanged).\n<!-- agent-continue:stop -->', 0.5)] }).reason, 'a question for the owner is open', 'the stop comment is a question, never a hand-off')
assert.equal(continueDecision({ ...base, comments: [...base.comments, cc('Erriccc', '/agent also do X', 2)] }).reason, 'a newer owner /agent started its own run')
assert.equal(continueDecision({ ...base, runStartedAt: undefined as any }).action, 'stop', 'no run start never dispatches')
assert.equal(continueDecision({ ...base, comments: [...base.comments, cc(BOTL, 'Question for owner: CI is still red after 2 automatic tries.', 0.5)] }).action, 'stop', "agent-ci-retry's stop counts as a question")
assert.equal(continueDecision({ ...base, comments: [cc(BOTL, 'Question for owner: old?', 7), ...base.comments] }).action, 'dispatch', 'a question the owner answered with /agent does not stop it')
const APP = 'osborn-voice-native[bot]'
assert.equal(continueDecision({ ...base, comments: [...base.comments, cc(APP, 'Question for owner: which?', 0.5)] }).action, 'stop', "the loop App's question counts as the agent's")
assert.equal(continueDecision({ ...base, comments: [...base.comments, cc('stranger[bot]', 'Question for owner: which?', 0.5)] }).action, 'dispatch', "another bot's question does not")
// Stop on no progress: head did not move and the same Not done set (either alone is progress).
assert.deepEqual(continueDecision({ ...base, moved: false, comments: [base.comments[0], prevHand, curHand('Not done:\n- [ ] tests\n- [ ] wire the API\nLeft off at: API')] }).action, 'stop')
assert.equal(continueDecision({ ...base, moved: false }).action, 'dispatch', 'Not done changed without a push')
assert.equal(continueDecision({ ...base, comments: [base.comments[0], prevHand, curHand('Not done:\n- [ ] tests\n- [ ] wire the API\nLeft off at: API')] }).action, 'dispatch', 'pushed with the same list')
// The merge-order note says "Not done" in its status but is no hand-off.
assert.equal(continueDecision({ ...base, comments: [base.comments[0], prevHand, curHand('Not done:\n- [ ] tests\nLeft off at: API'), cc(BOTL, MERGE_MARKER + '\n\n**Merge order: 1 of 2 open PRs. Status: not ready: open findings in Not done.**', 0.2)] }).action, 'dispatch', 'the merge note is not taken as the hand-off')
// Nothing to continue.
assert.equal(continueDecision({ ...base, comments: [base.comments[0], prevHand] }).reason, 'this run left no hand-off', 'a run killed before its hand-off does not continue')
assert.equal(continueDecision({ ...base, comments: [base.comments[0], curHand('Not done: nothing\nLeft off at: x')] }).reason, 'Not done is empty')
assert.equal(continueDecision({ ...base, comments: [base.comments[0], prevHand] }).action, 'stop', 'a missing hand-off is a posted stop, never silent')
assert.equal(continueDecision({ ...base, comments: [base.comments[0], curHand('Not done: nothing\nLeft off at: x')] }).action, 'skip', 'a finished run ends without a note')
// No "Left off at:" line (run 47029510931): Not done items alone continue, resuming from the first item.
assert.deepEqual(continueDecision({ ...base, comments: [base.comments[0], prevHand, curHand('Not done:\n- [ ] tests')] }), { action: 'dispatch', attempt: 1 }, 'Not done without Left off at continues')
assert.equal(continueDecision({ ...base, moved: false, comments: [base.comments[0], prevHand, curHand('Not done:\n- [ ] tests\n- [ ] wire the API')] }).action, 'stop', 'no-progress still stops without Left off at')
assert.equal(continueDecision({ ...base, comments: [base.comments[0], prevHand, curHand('Question for owner: which?\nNot done:\n- [ ] tests')] }).action, 'stop', 'an open question still stops without Left off at')
// No cap (owner decision): only no progress or an open question stops a chain; the count numbers the next run.
const five = [5.5, 5, 4.5, 4, 3.5].map(at)
assert.deepEqual(continueDecision({ ...base, trigger: 'continue', continueRuns: five }), { action: 'dispatch', attempt: 6 }, 'no hard cap on continuations')
assert.deepEqual(continueDecision({ ...base, continueRuns: [...five.map(() => at(8))] }), { action: 'dispatch', attempt: 1 }, 'runs before the /agent do not count')
assert.deepEqual(continueDecision({ ...base, comments: [...base.comments, cc('Erriccc', '/agent keep going', 3.2)], continueRuns: five }), { action: 'dispatch', attempt: 1 }, 'a new owner /agent restarts the numbering')
// Owner comments since the last completed run: T0 (earlier instruction), T1 (the /agent that replaced a queued run), T2 (mid-run).
{
  const res = cc(BOTL, 'Issue agent result (run 1):\nNot done: nothing', 10)
  const all = [cc('Erriccc', 'old, handled', 12), res, cc('Erriccc', 'T0 do A', 8), cc('stranger', 'noise', 7.5), cc('Erriccc', '/agent T1 do B', 7), cc('Erriccc', 'T2 do C', 2.5)]
  assert.deepEqual(ownerCommentsToHandle(all).map((c) => c.body), ['T0 do A', '/agent T1 do B', 'T2 do C'], 'all owner comments after the last result, not just the trigger')
  assert.deepEqual(ownerCommentsToHandle(all, 'Erriccc', at(3)).map((c) => c.body), ['T2 do C'], 'the pre-hand-off re-check sees only comments after the run start')
  assert.equal(ownerCommentsToHandle([cc('Erriccc', 'first', 3)]).length, 1, 'no earlier result: every owner comment')
  const same = [base.comments[0], prevHand, curHand('PR #40\nNot done:\n- [ ] wire the API\n- [ ] tests\nLeft off at: API')]
  assert.equal(continueDecision({ ...base, moved: false, comments: same }).action, 'stop', 'baseline: no progress stops')
  assert.equal(continueDecision({ ...base, moved: false, comments: [...same, cc('Erriccc', 'T2 also do C', 2.5)] }).action, 'dispatch', 'a mid-run owner comment is a reason to continue')
}
// Never after a CI fix run, nor for an unknown trigger.
assert.equal(continueDecision({ ...base, trigger: 'ci-retry' }).action, 'skip')
assert.equal(continueDecision({ ...base, trigger: '' }).action, 'skip')

// Merge order (#783): derived from links, CI and sign-off each run.
const pr = (number: number, o: any = {}) => ({ number, title: `PR ${number}`, body: '## What changed\n- Does thing ' + number + '\n\n## Steward\nCLEAN', draft: false, created_at: d(10 - number), head: { ref: `auto/${number}-x`, sha: `s${number}` }, base: { ref: 'main' }, ...o })
const green = { 'agent-tests': 'pass', 'agent-review': 'pass' }
const failed = { 'agent-tests': 'fail' }
const running = { 'agent-tests': 'pending' }
const prs3 = [
  pr(1, { body: '## What changed\nSmall fix\n## Steward\nCLEAN\nFixes #50' }),
  pr(2, { body: '## What changed\nBase work\n## Steward\nREFACTORED\nFixes #51 Fixes #52' }),
  pr(3, { body: '## What changed\nBuilds on it\n## Steward\nCLEAN\nDepends on #2', head: { ref: 'auto/3-x', sha: 's3' } }),
  pr(4, { body: '## Steward\n<!-- CLEAN | REFACTORED | BLOCK-resolved -->' }),
  pr(5, { draft: true }),
  pr(6),
  pr(7, { base: { ref: 'auto/6-x' } }),
]
const checks7 = { s1: green, s2: green, s3: green, s4: { 'agent-tests': 'pass' }, s5: green, s6: running, s7: green }
const o = mergeOrder({ openPrs: prs3, checks: checks7, closing: new Map([[1, [50]], [2, [51, 52]]]) })
assert.deepEqual(o.map((e) => e.number), [2, 1, 6, 4, 5, 3, 7], 'ready first, the PR that unblocks most (2: PR 3 + two issues) before 1; then CI running (6 unblocks 7), no sign-off and a green draft; blocked PRs last, never before what they wait on')
assert.deepEqual(o.map((e) => e.mark), ['ready', 'ready', 'not ready: CI running', 'not ready: no steward sign-off', 'draft: CI green and steward signed off, mark it ready', 'blocked by #2', 'blocked by #6'])
assert.equal(o[5].blockedBy[0], 2)
assert.deepEqual(o[0].unblocks, [3])
assert.match(o[0].why, /unblocks #3; closes #51, #52/)
assert.equal(o[0].line, 'Base work')
assert.equal(o[3].position, 4)
assert.ok(o.findIndex((e) => e.number === 3) > o.findIndex((e) => e.number === 2) && o.findIndex((e) => e.number === 7) > o.findIndex((e) => e.number === 6), 'a PR follows the PR it builds on')
assert.equal(mergeOrder({ openPrs: [pr(8, { head: { ref: 'f', sha: 'x' } })], checks: { x: failed } })[0].mark, 'not ready: CI red')
assert.equal(mergeOrder({ openPrs: [pr(8, { head: { ref: 'f', sha: 'x' } })], checks: {} })[0].mark, 'ready', 'no checks on a non-agent PR: no CI covers the paths')
assert.equal(mergeOrder({ openPrs: [pr(8)], checks: {} })[0].mark, 'not ready: CI running', 'an agent PR with no checks yet was just pushed')
assert.equal(mergeOrder({ openPrs: [pr(8)], checks: { s8: null } })[0].mark, 'not ready: CI running', 'unreadable checks are never ready')
assert.equal(mergeOrder({ openPrs: [pr(8)], checks: { s8: { 'agent-tests': 'pass', 'agent-review': 'fail' } } })[0].mark, 'not ready: CI red', 'a failing agent-review status is red')
assert.equal(mergeOrder({ openPrs: [pr(8, { head: { ref: 'f', sha: 'x' }, body: '## What changed\nx\n## Steward\nCLEAN\nNot done:\n- [ ] reviewer finding' })], checks: {} })[0].mark, 'not ready: open findings in Not done')
assert.equal(mergeOrder({ openPrs: [pr(8)], checks: { s8: green }, comments: { 8: [c('github-actions[bot]', 'Question for owner: ok?', 1)] } })[0].mark, 'waiting on you')
assert.equal(mergeOrder({ openPrs: [pr(9, { body: 'Depends on #99\n## Steward\nCLEAN' })], checks: { s9: green } })[0].mark, 'ready', 'a dependency that is not an open PR does not block')
assert.deepEqual(mergeOrder({ openPrs: [pr(10, { body: 'Depends on #11' }), pr(11, { body: 'Depends on #10' })] }).map((e) => e.number), [10, 11], 'a cycle still terminates')
const fork = pr(13, { head: { ref: 'main', sha: 'f', repo: { full_name: 'x/fork' } }, base: { ref: 'main', repo: { full_name: 'o/r' } } })
assert.equal(mergeOrder({ openPrs: [fork, pr(14, { base: { ref: 'main', repo: { full_name: 'o/r' } }, head: { ref: 'auto/14-x', sha: 's14', repo: { full_name: 'o/r' } } })], checks: { s14: green } }).find((e) => e.number === 14)!.mark, 'ready', "a fork's main branch is not a base anything stacks on")
assert.equal(ciState({}), 'none')
assert.equal(ciState(null), 'pending')
assert.equal(ciState({ a: 'pass', b: 'pending' }), 'pending')
assert.equal(ciState({ a: 'pass', b: 'fail' }), 'red')
assert.equal(signedOff('## Steward\nBLOCK-resolved: x'), true)
assert.equal(signedOff('## Steward\n<!-- CLEAN | REFACTORED -->'), false, 'the template comment is not a verdict')
// Same order again: nothing to write. Agent PRs only: a fork-style branch gets no note.
const notes = planNotes(o, {})
assert.deepEqual(notes.map((n) => [n.pr, n.action]), [[2, 'create'], [1, 'create'], [6, 'create'], [4, 'create'], [5, 'create'], [3, 'create'], [7, 'create']])
assert.deepEqual(planNotes(mergeOrder({ openPrs: [pr(12, { head: { ref: 'feature', sha: 'z' } })] }), {}), [])
assert.match(notes[0].body, /^<!-- merge-order -->\n\n\*\*Merge order: 1 of 7 open PRs\. Status: ready\.\*\*/)
const existing = (n: number, body: string, who = 'github-actions[bot]', id = 500 + n) => ({ id, user: { login: who }, body, created_at: d(1) })
const cm = { 2: [existing(2, notes[0].body)], 3: [existing(3, MERGE_MARKER + '\n\nstale')], 1: [existing(1, notes[1].body, 'stranger')], 6: [existing(6, notes[2].body), existing(6, 'dup ' + MERGE_MARKER, 'github-actions[bot]', 999)] }
const again = planNotes(o, cm)
assert.ok(!again.some((n) => n.pr === 2 || n.pr === 6), 'unchanged note: no write')
assert.deepEqual(again.find((n) => n.pr === 3), { pr: 3, action: 'update', id: 503, body: notes[5].body }, 'a changed note edits the same comment')
assert.equal(again.find((n) => n.pr === 1)!.action, 'create', "a stranger's look-alike is not ours")
const sent: any[] = []
assert.match(writeNotes(again, (m, path, b: any) => { sent.push([m, path]); return {} }), /4 created, 1 updated/)
assert.deepEqual(sent.find((x) => x[0] === 'PATCH'), ['PATCH', 'repos/Erriccc/osborn/issues/comments/503'])
assert.ok(sent.filter((x) => x[0] === 'POST').every((x) => /\/issues\/\d+\/comments$/.test(x[1])))
// The ledger leads with the order, shows a status on every item and folds long sections.
const big = ledger({ items: [], openPrs: prs3, checks: checks7 })
const bigMd = renderLedger(big, [[1, 2], [3, 4], [5, 6], [7, 8]], 'https://github.com/o/r', new Date(now))
assert.ok(bigMd.indexOf('## Merge next') < bigMd.indexOf('Waiting on you'))
assert.match(bigMd, /1\. \[#2\]\(https:\/\/github\.com\/o\/r\/pull\/2\) Base work: \*\*ready\*\*\.\n   Why here: /)
assert.match(bigMd, /<details>\n<summary><b>Likely duplicates \(4\)<\/b><\/summary>/)
assert.match(md, /Has leftovers\n\*\*no open PR\*\*: comment `\/agent`/, 'no open PR is for #23')
const lo = ledger({ items: [issue(23, 'Has leftovers', 4), { ...issue(40, 'Mentions only', 1), pull_request: {} }], openPrs: [pr(40, { body: '## What changed\n- [ ] #23 not started', head: { ref: 'auto/41-x', sha: 'q' } })], mergedPrs: [{ number: 30, body: 'Refs #23', merged_at: d(2) }], comments: { 23: [c('github-actions[bot]', 'Not done:\n- [ ] more', 1)] } })
assert.equal(lo.leftovers[0].openPr, null, 'an open PR that only mentions the issue does not hold it')
assert.equal(ledger({ items: [issue(23, 'Has leftovers', 4)], openPrs: [pr(40, { head: { ref: 'auto/23-x', sha: 'q' } })], mergedPrs: [{ number: 30, body: 'Refs #23', merged_at: d(2) }], comments: { 23: [c('github-actions[bot]', 'Not done:\n- [ ] more', 1)] } }).leftovers[0].openPr, 40, "the PR's own issue does")
// A draft (the issue agent opens every PR as one) is judged on CI and sign-off first; a cancelled run is not a failure.
assert.equal(mergeOrder({ openPrs: [pr(8, { draft: true })], checks: { s8: failed } })[0].mark, 'not ready: CI red (draft)')
assert.equal(ciState({ a: 'pass', ledger: 'fail' }), 'green', 'a superseded ledger job is not a failure')
assert.equal(ciState({ a: 'pass', 'agent-tests': 'fail' }), 'red', 'a check cancelled by hand is not green')
assert.equal(mergeOrder({ openPrs: [pr(8, { labels: [{ name: 'needs:founder' }] })], checks: { s8: green } })[0].mark, 'waiting on you')
assert.deepEqual(mergeOrder({ openPrs: [pr(8, { body: '## Steward\nCLEAN\nRefs #70' }), pr(9, { head: { ref: 'f', sha: 'x' }, body: '## Steward\nCLEAN\nFixes #71' })], checks: { s8: green, x: green }, closing: new Map([[9, [71]]]) }).map((e) => [e.number, e.worksOn, e.closes]), [[8, [8], []], [9, [], [71]]], 'a closing reference counts as closing; the issue a PR is for counts as unblocked work')
// An agent PR whose body has no steward verdict is signed off by a passing agent-review on its head; another PR is not.
assert.equal(signedOff('no verdict', { 'agent-review': 'pass' }, true), true)
assert.equal(signedOff('no verdict', { 'agent-review': 'pass' }, false), false)
assert.equal(mergeOrder({ openPrs: [pr(8, { body: '## What changed\nx' })], checks: { s8: green } })[0].mark, 'ready')
assert.equal(mergeOrder({ openPrs: [pr(8, { body: '## What changed\nx', head: { ref: 'f', sha: 'x' } })], checks: { x: green } })[0].mark, 'not ready: no steward sign-off')
// A fork's own '## Steward CLEAN' is not a sign-off; the agent's progress comment Not done list counts as open findings.
const forkPr = pr(70, { head: { ref: 'auto/70-x', sha: 'f70', repo: { full_name: 'x/r' } }, base: { ref: 'main', repo: { full_name: 'o/r' } } })
assert.equal(mergeOrder({ openPrs: [forkPr], checks: { f70: green } })[0].mark, 'not ready: fork, needs your review')
const handoff = (body: string) => ({ 71: [c('osborn-voice-native[bot]', body, 1)] })
assert.equal(mergeOrder({ openPrs: [pr(71)], checks: { s71: green }, comments: handoff('Not done:\n- [ ] [MINOR] a finding') })[0].mark, 'not ready: open findings in Not done')
assert.equal(mergeOrder({ openPrs: [pr(71)], checks: { s71: green }, comments: handoff('Not done: nothing') })[0].mark, 'ready')
assert.match(mergeOrder({ openPrs: [pr(72, { head: { ref: 'f', sha: 'n72' } })], checks: {} })[0].why, /no CI ran/)
assert.deepEqual(refsOnly('Closes on proof #8\nCloses on proof: #9'), [9], 'the proof line needs its colon, as post-merge-check reads it')
assert.ok(isAgentPr({ head: { ref: 'auto/5-x' }, base: {} }) && !isAgentPr({ head: { ref: 'feat/x' }, base: {} }) && !isAgentPr(forkPr))
// A title with markdown characters is escaped once, where it is shown.
const esc = ledger({ items: [{ ...issue(40, 'x', 1), pull_request: {} }], openPrs: [pr(40, { body: '## What changed\n- Fix [a] thing' })], comments: { 40: [c('github-actions[bot]', 'Question for owner: ok?', 1)] } })
assert.equal(esc.waiting[0].title, 'Fix [a] thing')
assert.ok(renderLedger(esc, []).includes('Fix \\[a\\] thing') && !renderLedger(esc, []).includes('\\\\['), 'escaped once')
// The agent asks on the issue: a PR for an issue with an open question or needs:founder is waiting on you, however green it is.
const asked = (items: any[], comments: any) => mergeOrder({ openPrs: [pr(60, { draft: true, head: { ref: 'auto/50-x', sha: 'k' } })], items, comments, checks: { k: green } })[0].mark
assert.equal(asked([issue(50, 'q', 3)], { 50: [c('github-actions[bot]', 'Question for owner: ok?', 1)] }), 'waiting on you')
assert.equal(asked([issue(50, 'q', 3, { labels: [{ name: 'needs:founder' }] })], {}), 'waiting on you')
assert.equal(asked([issue(50, 'q', 3)], {}), 'draft: CI green and steward signed off, mark it ready')
// The agent never waits on CI: a hand-off of only pending checks starts no continuation (the CI sweep follows them).
for (const item of ['checks pending on abc1234', 'agent-review pending on `0123456789abcdef0123456789abcdef01234567`', 'typecheck, agent-tests and frontend-lint pending on deadbee (run 1)'])
  assert.ok(ciPending(item), item)
for (const item of ['wire the API', 'tests', 'agent-review did not run', 'checks failed on abc1234', 'pending on owner answer',
  'wire the API, checks pending on abc1234', 'wire the API and checks pending on abc1234', 'checks pending on ABC1234', 'checks pending on abc1234 and then wire the API'])
  assert.ok(!ciPending(item), item)
{
  const pend = [base.comments[0], prevHand, curHand('Not done:\n- [ ] checks pending on abc1234\n- [ ] agent-review pending on abc1234')]
  assert.equal(continueDecision({ ...base, comments: pend }).action, 'skip', 'pending checks alone: no continuation')
  assert.deepEqual(continueDecision({ ...base, comments: pend, ciGreen: true }), { action: 'wrapup' }, 'checks went green while the run was live: the wrap-up starts here')
  assert.equal(continueDecision({ ...base, comments: pend, ciGreen: true, wrapupRan: true }).action, 'skip', 'at most one wrap-up per head')
  assert.equal(continueDecision({ ...base, trigger: 'continue', comments: pend, ciGreen: true }).action, 'wrapup')
  const mixed = [base.comments[0], prevHand, curHand('Not done:\n- [ ] checks pending on abc1234\n- [ ] tests')]
  assert.deepEqual(continueDecision({ ...base, comments: mixed }), { action: 'dispatch', attempt: 1 }, 'real work left still continues')
  assert.equal(continueDecision({ ...base, comments: [...pend, cc(BOTL, 'Question for owner: which?', 0.5)], ciGreen: true }).action, 'stop', 'an open question still stops')
  // A CI fix run or wrap-up that pushed is followed by CI; one that pushed nothing stops (no hard cap on fix runs).
  assert.equal(continueDecision({ ...base, trigger: 'wrapup' }).action, 'skip', 'a wrap-up that pushed: CI starts the next run')
  // Its pushed head went green while it was live (the CI sweep skips a live run): the wrap-up starts here, once.
  for (const trigger of ['ci-retry', 'wrapup']) {
    assert.deepEqual(continueDecision({ ...base, trigger, moved: true, ciGreen: true }), { action: 'wrapup' }, `${trigger} pushed, head green`)
    assert.equal(continueDecision({ ...base, trigger, moved: true, ciGreen: true, wrapupRan: true }).action, 'skip', `${trigger} pushed, wrap-up already ran`)
  }
  assert.deepEqual(continueDecision({ ...base, trigger: 'ci-retry', moved: false }), { action: 'stop', reason: 'the CI fix run pushed no new commit' })
  assert.equal(continueDecision({ ...base, trigger: 'ci-retry', moved: false, comments: [...base.comments, cc('Erriccc', '/agent fix it', 2)] }).action, 'skip', 'a newer /agent carries the chain')
  assert.equal(continueDecision({ ...base, trigger: 'wrapup', moved: false, comments: [base.comments[0], prevHand, curHand('Not done: nothing')] }).action, 'skip', 'a finished wrap-up ends quietly')
  assert.equal(continueDecision({ ...base, trigger: 'wrapup', moved: false, comments: [base.comments[0], prevHand, curHand('Not done:\n- [ ] [MINOR] a.ts:1 x')] }).reason,
    'the wrap-up pushed nothing and Not done has items', 'MINOR findings left on a draft go to the owner')
  assert.equal(continueDecision({ ...base, trigger: 'wrapup', moved: false, comments: pend }).action, 'skip')
}
// The workflow's continue step: every non-dispatch, non-skip outcome writes the stop note; skip writes nothing.
{
  const { readFileSync, mkdtempSync, existsSync } = await import('node:fs')
  const { execFileSync } = await import('node:child_process')
  const { tmpdir } = await import('node:os')
  const yml = readFileSync(new URL('../../.github/workflows/issue-agent.yml', import.meta.url), 'utf8')
  const run = /\n {6}- id: decide\n[\s\S]*?\n {8}run: \|\n([\s\S]*?)\n {6}#/.exec(yml)![1].replace(/^ {10}/gm, '')
  const decide = (line: string | null) => {
    const dir = mkdtempSync(`${tmpdir()}/continue-`)
    const stub = line === null ? 'exit 1' : `printf '%b\\n' ${JSON.stringify(line)}`
    const script = run.replace(/npx --yes tsx@[\d.]+ scripts\/issue-sweep\.ts --continue[^)]*/, `{ ${stub}; }`)
    assert.notEqual(script, run, 'the stub replaced the decision command')
    execFileSync('bash', ['-e', '-c', script], { env: { ...process.env, RUNNER_TEMP: dir, GITHUB_OUTPUT: `${dir}/out` }, encoding: 'utf8' })
    const out = existsSync(`${dir}/out`) ? readFileSync(`${dir}/out`, 'utf8') : ''
    return { out, note: existsSync(`${dir}/continue-stop.md`) ? readFileSync(`${dir}/continue-stop.md`, 'utf8') : null }
  }
  assert.deepEqual(decide('npm noise\ndispatch 2'), { out: 'attempt=2\n', note: null })
  assert.deepEqual(decide('wrapup'), { out: 'attempt=1\nmode=wrapup\n', note: null }, 'the wrap-up goes through continue-dispatch')
  assert.deepEqual(decide('skip Not done is empty'), { out: '', note: null }, 'a finished run posts nothing')
  const s1 = decide('stop a question for the owner is open')
  assert.equal(s1.out, 'stop=true\n')
  assert.match(s1.note!, /^Question for owner: automatic continuing stopped \(a question for the owner is open\)\./)
  assert.match(decide('stop this run left no hand-off').note!, /\(this run left no hand-off\)/)
  assert.match(decide('').note!, /unexpected decision output/, 'empty output still posts a reason')
  assert.match(decide(null).note!, /\(the continue decision failed\)/, 'a crashed decision still posts a reason')
}
// #783 owner direction: what an answer unlocks, physical asks apart, merge now, close now, overlapping PRs.
{
  const its = [issue(70, 'Older, unlocks nothing', 9), issue(60, 'Asked, unlocks work', 5), { ...issue(62, 'Waits on 60', 4), body: 'Depends on #60' }, issue(71, 'Needs a keyboard', 6)]
  const cm = {
    70: [c('github-actions[bot]', 'Question for owner: which colour?', 8)],
    60: [c('github-actions[bot]', 'Question for owner: which model?', 4)],
    71: [c('github-actions[bot]', 'Question for owner: apply the workflow patch with `/apply-workflows`.', 5)],
  }
  const wp = pr(61, { head: { ref: 'auto/60-y', sha: 's61' } })
  const lu = ledger({ items: its, openPrs: [wp], comments: cm, checks: { s61: green } })
  assert.deepEqual(lu.waiting.map((w) => w.number), [60, 70, 71], 'the answer that unlocks the most first, then the oldest')
  assert.deepEqual(lu.waiting[0].unlocks, { prs: [61], issues: [62] })
  assert.deepEqual(lu.waiting.map((w) => w.kind), ['decision', 'decision', 'physical'])
  const md = renderLedger(lu, [], 'https://github.com/o/r', new Date(now))
  assert.match(md, /## Needs you physically \(1\)\n- \[#71\]/)
  assert.match(md, /## Waiting on you \(2\)\n- \[#60\].*\n.*> which model\?\n {2}Unlocks 2: \[#61\]\(https:\/\/github\.com\/o\/r\/pull\/61\) \(waiting on you\), \[#62\]/)
  assert.ok(md.indexOf('## Needs you physically') < md.indexOf('Waiting on you'), 'keyboard steps come before decisions')
  // Merge now: only a ready, non-draft PR with green checks.
  const mo = mergeOrder({ openPrs: prs3, checks: checks7, closing: new Map([[1, [50]], [2, [51, 52]]]) })
  assert.deepEqual(mergeNow(mo).map((e) => e.number), [2, 1], 'drafts, running CI and unsigned PRs are not merge now')
  assert.match(renderLedger({ waiting: [], order: mo, mergeNow: mergeNow(mo), leftovers: [] }, [], 'https://github.com/o/r', new Date(now)), /## Merge now \(2\)\n- \[#2\].*\(unblocks #3\)/)
  // Close now: a merged PR closes it and nothing is left or open on it.
  const cl = [{ number: 5, title: 'a', prs: [] }, { number: 6, title: 'b', prs: [] }, { number: 7, title: 'c', prs: [] }]
  assert.deepEqual(closeNow(cl, [{ number: 5 }], [{ closes: [], worksOn: [7] }]).map((x) => x.number), [6], 'leftovers and an open PR keep it off Close now')
  assert.match(renderLedger({ waiting: [], leftovers: [], closeNow: [{ number: 6, title: 'b', prs: [{ pr: 9, how: 'closed' }] }] }, [], 'https://github.com/o/r', new Date(now)), /## Close now \(1\)\n- \[#6\].*closed in \[#9\].*no unchecked leftovers/)
  // Overlapping PRs: the same issue, or titles that share most key terms.
  const ov = overlappingPrs([pr(82, { head: { ref: 'auto/90-a', sha: 'a' } }), pr(83, { head: { ref: 'auto/90-b', sha: 'b' } }), pr(84, { title: 'Voice fallback speech provider switch' }), pr(85, { title: 'Voice fallback speech provider switch retry' }), pr(86, { title: 'Unrelated thing', head: { ref: 'auto/86-x', sha: 'c' } }), pr(87, { head: { ref: 'auto/90-c', sha: 'd', repo: { full_name: 'fork/x' } }, base: { ref: 'main', repo: { full_name: 'o/r' } } })])
  assert.deepEqual(ov, [[82, 83], [84, 85]], 'a fork is never grouped')
  assert.match(renderLedger({ waiting: [], leftovers: [], overlaps: ov }, [], 'https://github.com/o/r', new Date(now)), /## Overlapping PRs \(2\)\n- \[#82\].*\[#83\]/)
}
// Leftovers after merge: the issue's newest bot list, the owner's carried list, the merged PR's body and its last hand-off, as one list.
{
  const BOT = 'github-actions[bot]'
  const merged = (number: number, body: string, o: any = {}) => ({ number, title: `Merged ${number}`, body, merged_at: d(2), ...o })
  const left = (o: any) => ledger({ items: [issue(23, 'Has leftovers', 4)], ...o }).leftovers
  assert.deepEqual(mergeItems(['Add `tests`', 'b'], ['add  tests', 'B', 'c']), ['Add `tests`', 'b', 'c'], 'case, spaces and backticks do not make an item new')
  assert.deepEqual(mergeItems(['wire the API.', 'Wire the API'], ['wire the API!', 'wire the API;', 'wire the API:', 'wire the API,']), ['wire the API.'], 'trailing punctuation does not make an item new')
  assert.deepEqual(mergeItems(['wire the API'], ['wire the API?']), ['wire the API'], 'a trailing question mark folds')
  assert.deepEqual(mergeItems(['wire the API'], ['wire the API?.'], ['wire the API!?']), ['wire the API'], 'mixed trailing marks fold')
  assert.deepEqual(mergeItems(['confirm with owner?'], ['confirm with owner']), ['confirm with owner?'], 'a question-form leftover folds onto its plain form')
  assert.deepEqual(mergeItems(["don't wire it"], ['don’t wire it']), ["don't wire it"], 'straight and curly apostrophes fold')
  for (const v of ['[Fix the thing]', 'Fix **the** thing', '[**Fix the thing**]', '*[Fix the thing]*', '## Fix the thing', '[Fix the thing](https://example.com)']) assert.deepEqual(mergeItems([v], ['Fix the thing']), [v], `${v} folds onto its plain form`)
  assert.equal(mergeItems(['Fix the thing'], ['Fix the other thing']).length, 2, 'distinct items stay separate')
  assert.deepEqual(mergeItems(['[release notes](https://a.example/1)'], ['[release notes](https://b.example/2)']), ['[release notes](https://a.example/1)', '[release notes](https://b.example/2)'], 'same link text with different URLs stays two items')
  assert.deepEqual(mergeItems(['[release notes](https://a.example/1)'], ['[release notes](https://a.example/1)'], ['release notes']), ['[release notes](https://a.example/1)'], 'same URL and a bare twin still fold')
  assert.deepEqual(mergeItems(['wire the API'], ['wire the API’']), ['wire the API'], 'a trailing curly apostrophe folds')
  assert.deepEqual(mergeItems(['“wire the API”'], ['wire the API']), ['“wire the API”'], 'a leading curly double quote folds')
  assert.deepEqual(mergeItems(['wire the API'], ['‘wire the API’']), ['wire the API'], 'a leading curly single quote folds')
  assert.deepEqual(mergeItems(['**“wire the API”**'], ['wire the API']), ['**“wire the API”**'], 'a curly quote inside emphasis folds')
  assert.deepEqual(mergeItems(['wire the API'], ['wire the API)'], ['wire the API"'], ['wire the API”'], ['wire the API…']), ['wire the API'], 'trailing closers and a single-char ellipsis fold')
  for (const v of ['wire the API*', 'wire the API**', 'wire the API]', 'wire the API_', '*wire the API*', '**wire the API**', '_wire the API_']) assert.deepEqual(mergeItems(['wire the API'], [v]), ['wire the API'], `markdown mark folds: ${v}`)
  assert.deepEqual(mergeItems(['fix 2*3 calc'], ['fix 23 calc']), ['fix 2*3 calc', 'fix 23 calc'], 'a literal asterisk between digits is content')
  assert.deepEqual(mergeItems(['fix a*b test'], ['fix ab test']), ['fix a*b test', 'fix ab test'], 'a literal asterisk between letters is content')
  assert.equal(mergeItems(['use snake_case name'], ['use snake_case name_']).length, 1, 'inner underscores are kept, a trailing one folds')
  for (const v of ['> wire the API', '- wire the API', '~~wire the API~~', '> - ~~wire the API~~']) assert.deepEqual(mergeItems([v], ['wire the API']), [v], `blockquote, dash bullet and strikethrough fold: ${v}`)
  for (const v of ['-', '#', '##', '> -', '>', '~~', '*']) assert.deepEqual(mergeItems([v], []), [], `marker-only item is dropped: ${v}`)
  assert.deepEqual(mergeItems(['a ~~ b'], ['a b']), ['a ~~ b'], 'a spaced standalone ~~ leaves no double space in the key')
  assert.deepEqual(mergeItems(['fix ~~old~~ thing'], ['fix old thing']), ['fix ~~old~~ thing'], 'attached strikethrough still folds')
  assert.equal(mergeItems(['> wire the API'], ['wire the other API']).length, 2, 'distinct items stay distinct')
  for (const v of ['* wire the API', '+ wire the API', '1. wire the API', '1) wire the API', '> * ~~wire the API~~']) assert.deepEqual(mergeItems([v], ['wire the API']), [v], `asterisk, plus and numbered markers fold: ${v}`)
  assert.equal(mergeItems(['* wire the API'], ['* water the API']).length, 2, 'distinct bulleted items stay distinct')
  assert.equal(mergeItems(['2*3 calc'], ['23 calc']).length, 2, 'a literal asterisk in content is kept')
  assert.deepEqual(mergeItems(['wire the API, checks pending on abc1234']), ['wire the API, checks pending on abc1234'], 'a real leftover that mentions pending checks is kept')
  // PR body: unticked items under its Not done heading; a template comment is not one.
  const body = 'Refs #23\n\n## Not done\n- [ ] wire the API\n- [x] shipped\n- [ ] Add `tests`\n<!-- - [ ] template -->\n\n## Tested\n- [ ] t'
  assert.deepEqual(prLeftovers({ number: 30, body }), ['wire the API', 'Add `tests`'])
  assert.deepEqual(left({ mergedPrs: [merged(30, body)], comments: { 23: [c(BOT, 'Not done:\n- [ ] add tests\n- [ ] docs', 1)] } }),
    [{ number: 23, title: 'Has leftovers', prs: [30], items: ['add tests', 'docs', 'wire the API'], openPr: null }], 'PR body items join the issue list, repeats dropped')
  // The PR's last hand-off comment, not an earlier one, agent-review's or the merge-order note.
  const pc = { 30: [c(BOT, 'Not done:\n- [ ] early', 5), c(BOT, 'Hand-off\nNot done:\n- [ ] late item\n- [ ] docs', 3),
    c(BOT, '<!-- agent-review -->\nNot done:\n- [ ] review noise', 2), c(BOT, `${MERGE_MARKER}\nStatus: not ready: open findings in Not done\n- [ ] merge noise`, 1)] }
  assert.deepEqual(left({ mergedPrs: [merged(30, 'Refs #23')], comments: { ...pc, 23: [c(BOT, 'Not done:\n- [ ] docs', 1)] } })[0].items, ['docs', 'late item'])
  // An old merged PR adds no items of its own, but its issue keeps the row for the issue's own unticked list.
  assert.deepEqual(left({ mergedPrs: [merged(30, 'Refs #23\n## Not done\n- [ ] from body', { merged_at: d(20) })], comments: { 23: [c(BOT, 'Not done:\n- [ ] docs', 1)] }, orphanSince: d(14) }),
    [{ number: 23, title: 'Has leftovers', prs: [30], items: ['docs'], openPr: null }], 'a PR merged before the window is not read, the issue still gets its row')
  // A later merged PR replaces an earlier one's list: what the earlier one left is judged by the newest.
  assert.deepEqual(left({ mergedPrs: [merged(30, 'Refs #23\n## Not done\n- [ ] early gap', { merged_at: d(3) }), merged(31, 'Refs #23', { merged_at: d(2) })], comments: { 23: [c(BOT, 'Not done:\n- [ ] docs', 1)] } })[0].items, ['docs'])
  // The owner's carried list counts (and dedupes); a stranger's look-alike does not.
  const carried = (who: string) => c(who, '## Not done (carried from merged PR #30)\n- [ ] carried item\n- [ ] DOCS', 1)
  assert.deepEqual(left({ mergedPrs: [merged(30, 'Refs #23')], comments: { 23: [c(BOT, 'Not done:\n- [ ] docs', 2), carried('Erriccc')] } })[0].items, ['docs', 'carried item'])
  assert.deepEqual(left({ mergedPrs: [merged(30, 'Refs #23')], comments: { 23: [carried('stranger')] } }), [])
  // A merged PR with no linked issue gets its own row, by PR number, only with unticked items and inside the window.
  const solo = ledger({ items: [], mergedPrs: [merged(77, '## Not done\n- [ ] orphan item'), merged(78, '## Not done\n- [x] all done'), merged(79, 'Fixes #5\n## Not done\n- [ ] linked'), merged(80, '## Not done\n- [ ] old', { merged_at: d(30) })], comments: { 77: [c(BOT, 'Not done:\n- [ ] from hand-off', 1)] }, orphanSince: d(14) }).leftovers
  assert.deepEqual(solo, [{ number: 77, title: 'Merged 77', prs: [77], items: ['orphan item', 'from hand-off'], openPr: null, pr: true }], 'nothing unticked, a linked PR and one merged before the window get no row')
  const soloMd = renderLedger({ waiting: [], leftovers: solo }, [], 'https://github.com/o/r', new Date(now))
  assert.match(soloMd, /### \[#77\]\(https:\/\/github\.com\/o\/r\/pull\/77\) Merged 77\n\*\*merged with no linked issue\*\*: open an issue for what is left\.\n- \[ \] orphan item/)
  assert.doesNotMatch(soloMd, /comment `\/agent` on the issue/, 'no /agent line for a PR row')
}
// A merge-main run is followed by CI like a CI fix run; one that pushed nothing stops with a question.
assert.equal(continueDecision({ ...base, trigger: 'merge-main' }).action, 'skip', 'a merge-main run that pushed: CI starts the next run')
assert.deepEqual(continueDecision({ ...base, trigger: 'merge-main', moved: true, ciGreen: true }), { action: 'wrapup' })
assert.deepEqual(continueDecision({ ...base, trigger: 'merge-main', moved: false }), { action: 'stop', reason: 'the merge-main run pushed no new commit' })
// A live issue-agent run on the PR: any dispatched kind, a merge-main run included, its issue's start, a comment run, a fresh owner /agent.
{
  const live = (o: any) => agentRunLive({ pr: 40, issue: 12, now, ...o })
  for (const t of ['Merge main pr-40 ' + 'a'.repeat(40), 'CI retry pr-40 try 1', 'Continue pr-40 try 2', 'Rework pr-40 try 1', 'Wrap-up pr-40 x', 'Start issue-12'])
    assert.equal(live({ liveTitles: [t] }), true, t)
  assert.equal(live({ liveTitles: ['Merge main pr-400 x', 'Start issue-120'] }), false, 'other PRs')
  assert.equal(live({ liveEventTitles: ['The issue'], targetTitles: ['The PR', 'The issue'] }), true)
  assert.equal(live({ comments: [{ user: { login: 'Erriccc' }, body: '/agent go', created_at: new Date(now - 10 * 60e3).toISOString() }] }), true)
  assert.equal(live({}), false)
  // #1103: bounded by run state, bad timestamps ignored, shared titles not matched.
  const ask = (min: number) => [{ user: { login: 'Erriccc' }, body: '/agent go', created_at: new Date(now - min * 60e3).toISOString() }]
  assert.equal(live({ comments: ask(200) }), false, 'runs not read: the 150-minute window holds')
  assert.equal(live({ comments: ask(130) }), true)
  assert.equal(live({ runsRead: true, liveTitles: ['Other thing'], comments: ask(200) }), true, 'queued behind another run past 150 minutes')
  assert.equal(live({ runsRead: true, comments: ask(30) }), false, 'no run unfinished and no run created: only a short grace counts')
  assert.equal(live({ runsRead: true, comments: ask(5) }), true, 'a run not yet created')
  assert.equal(live({ comments: [...ask(10), { user: { login: 'Erriccc' }, body: '/agent x', created_at: 'garbage' }] }), true, 'a bad timestamp does not disable the /agent leg')
  assert.equal(live({ liveEventTitles: ['Same'], targetTitles: ['Same'], otherTitles: ['Same'] }), false, 'a title another open item carries names no run')
}
// Related (#783): issues, epic, sibling PRs on the epic, open PRs changing the same files; derived, nothing stored.
{
  const its = [issue(200, 'Ledger epic', 20), { ...issue(201, 'First piece', 9), body: 'Part of #200' }, { ...issue(202, 'Second piece', 8), body: 'Part of #200' }]
  const ps = [pr(301, { head: { ref: 'auto/201-a', sha: 's301' } }), pr(302, { head: { ref: 'auto/202-b', sha: 's302' } }), pr(303, { head: { ref: 'auto/999-z', sha: 's303' }, body: 'Part of #200\n## Steward\nCLEAN' }), pr(304, { head: { ref: 'auto/998-q', sha: 's304' } })]
  const files = { 301: ['a.ts', 'package-lock.json'], 302: ['b.ts', 'a.ts', 'package-lock.json'], 303: ['a.ts'], 304: ['package-lock.json', 'CHANGELOG.md'] }
  assert.equal(epicOf(its[1]), 200)
  assert.equal(epicOf({ body: 'Fixes #5' }), null)
  const r1 = relatedOf(301, { openPrs: ps, items: its, files })
  assert.deepEqual(r1, { issues: [201], epic: 200, siblings: [302, 303], sameFiles: [{ pr: 302, files: ['a.ts'] }, { pr: 303, files: ['a.ts'] }], unread: [] })
  assert.equal(relatedLine(r1), 'Related: issues #201; epic #200; sibling PRs `#302`, `#303`; same files as `#302` (`a.ts`), `#303` (`a.ts`).')
  assert.equal(relatedLine(relatedOf(304, { openPrs: ps, items: its, files })), 'Related: issues #998.', 'a lockfile or the changelog is not a shared file')
  assert.equal(relatedLine(relatedOf(999, { openPrs: ps })), '', 'an unknown PR is connected to nothing')
  assert.equal(relatedOf(301, { openPrs: [ps[0], pr(305, { head: { ref: 'auto/201-b', sha: 's305' } })], items: its }).siblings[0], 305, 'two PRs on one issue are siblings')
  const mo = mergeOrder({ openPrs: ps, items: its, files, checks: { s301: green } })
  const notes = planNotes(mo, {})
  assert.match(notes.find((n) => n.pr === 301)!.body, /\n\nWhy here: [^\n]*\n\nRelated: issues #201; epic #200; sibling PRs `#302`, `#303`; same files as/)
  assert.deepEqual(planNotes(mo, { 301: [{ id: 9, user: { login: 'github-actions[bot]' }, body: notes.find((n) => n.pr === 301)!.body, created_at: d(1) }] }).map((n) => n.pr).includes(301), false, 'same related line: no write')
  const unread = planNotes(mergeOrder({ openPrs: ps, items: its, files: {}, checks: { s301: green } }), { 301: [{ id: 9, user: { login: 'github-actions[bot]' }, body: notes.find((n) => n.pr === 301)!.body, created_at: d(1) }] })
  assert.equal(unread.some((n) => n.pr === 301), false, 'unread file lists leave a note that names shared files as it is')
  const prior301 = [{ id: 9, user: { login: 'github-actions[bot]' }, body: notes.find((n) => n.pr === 301)!.body, created_at: d(1) }]
  const moved = planNotes(mergeOrder({ openPrs: ps, items: its, files: {}, checks: {} }), { 301: prior301 }).find((n) => n.pr === 301)!
  assert.match(moved.body, /Related: issues #201; epic #200; sibling PRs `#302`, `#303`; same files as `#302` \(`a\.ts`\), `#303` \(`a\.ts`\)\./, 'the old Related line is kept')
  assert.notEqual(moved.body, prior301[0].body, 'the rest of the note is still rewritten')
  // One unread list only keeps that PR's entry; the others and the rest of the line are rebuilt.
  const part = { ...files, 303: undefined as any }
  delete part[303]
  const mo2 = mergeOrder({ openPrs: ps.filter((x) => x.number !== 304), items: its, files: { ...part, 302: ['z.ts'] }, checks: { s301: green } })
  const e301 = mo2.find((x) => x.number === 301)
  assert.deepEqual(e301.related.unread, [303])
  const part301 = planNotes(mo2, { 301: prior301 }).find((n) => n.pr === 301)!
  assert.match(part301.body, /same files as `#303` \(`a\.ts`\)\./, 'the unread PR keeps its old entry; #302 no longer shares a file')
  assert.match(relatedLine({ issues: [], epic: null, siblings: [], unread: [], sameFiles: [{ pr: 304, files: ['m/(tabs)/i.tsx'] }] }).replace(/^.*?same files as /, ''), /^`#304` \(`m\/\(tabs\)\/i\.tsx`\)\.$/)
  assert.equal(relatedLine({ issues: [], epic: null, siblings: [], unread: [], sameFiles: [{ pr: 302, files: ['a', 'b', 'c', 'd'] }] }), 'Related: same files as `#302` (`a`, `b` and 2 more).')
  // Ledger: waiting rows group under their epic with the epic's other open PRs.
  const cm = { 201: [c('github-actions[bot]', 'Question for owner: which?', 3)], 202: [c('github-actions[bot]', 'Question for owner: and this?', 2)] }
  const lw = ledger({ items: its, openPrs: ps, comments: cm, checks: { s301: green }, files })
  assert.deepEqual(lw.waiting.map((w) => [w.number, w.epic, w.sameEpic]), [[201, 200, [302, 303]], [202, 200, [301, 303]]])
  const md = renderLedger(lw, [], 'https://github.com/o/r', new Date(now))
  assert.match(md, /## Waiting on you \(2\)\n\*\*Epic \[#200\]\(https:\/\/github\.com\/o\/r\/issues\/200\) Ledger epic\*\* \(2 waiting\)\n- \[#201\]/)
  assert.match(md, /Unlocks 1: \[#301\][^\n]*\n {2}Same epic, open PRs: \[#302\]\([^)]*\) \([^)]*\), \[#303\]/)
}
// Two-way (#783): an issue row shows each open PR's status; a PR's note quotes the open questions on its related issues; an answered one clears.
{
  const its = [issue(200, 'Ledger epic', 20), { ...issue(201, 'First piece', 9), body: 'Part of #200' }]
  const ps = [pr(301, { head: { ref: 'auto/201-a', sha: 's301' } })]
  const cm = { 201: [c('github-actions[bot]', 'Question for owner: keep the old order?', 3)] }
  const lw = ledger({ items: its, openPrs: ps, comments: cm, checks: { s301: green } })
  const e = lw.order.find((x) => x.number === 301)!
  assert.deepEqual(e.asks, [{ number: 201, text: 'keep the old order?' }], 'the issue question shows on its PR')
  assert.match(planNotes(lw.order, {}).find((n) => n.pr === 301)!.body, /Open on issues: #201 "keep the old order\?"\./)
  assert.match(renderLedger(lw, [], 'https://github.com/o/r', new Date(now)), /Unlocks 1: \[#301\]\([^)]*\) \(waiting on you\)/, 'the issue row names the PR status')
  // The owner answers on another item, naming the issue: the row retires and the PR note no longer carries it.
  const ans = ledger({ items: its, openPrs: ps, comments: { ...cm, 202: [c('Erriccc', 'Answers #201: yes keep it', 1)] }, checks: { s301: green } })
  assert.deepEqual(ans.order.find((x) => x.number === 301)!.asks, [], 'an answered question clears from the PR')
  assert.doesNotMatch(planNotes(ans.order, {}).find((n) => n.pr === 301)!.body, /Open on issues/)
}
{
  // A live call's "taken"/"released" marker, posted with the owner's token, is never an owner instruction or objection (#993).
  const at = (m: number) => new Date(Date.UTC(2026, 11, 1, 0, m)).toISOString()
  const mk = (login: string, body: string, m: number) => ({ user: { login }, body, created_at: at(m) })
  const marker = mk('Erriccc', '<!-- osborn-local:taken -->\nAutomated note', 2)
  assert.deepEqual(ownerCommentsToHandle([mk('Erriccc', 'do A', 1), marker]).map((c) => c.body), ['do A'], 'ownerCommentsToHandle skips markers')
  assert.ok(proofPosted([mk('osborn-voice-native[bot]', `${PROOF_MARKER}\nproof`, 1), marker]), 'a marker after the proof is no objection')
}


// #1009: the sweep decides the CI retry, the stop and the rate-limit rerun per open PR (no per-event decide job for a failed check).
{
  const { planCi } = await import('../../scripts/issue-sweep.js')
  const HEAD = 'a'.repeat(40), OLD = 'b'.repeat(40)
  const pr = (extra: any = {}) => ({ number: 40, title: 'Fix x', draft: true, head: { ref: 'auto/12-x', sha: HEAD, repo: { full_name: 'o/r' } }, base: { ref: 'main', repo: { full_name: 'o/r' } }, ...extra })
  const run = (name: string, conclusion: string) => ({ id: 1, name, status: 'completed', conclusion })
  const red = { checkRuns: [run('typecheck (agent)', 'failure')], statuses: [] }
  const green = { checkRuns: [run('typecheck (agent)', 'success')], statuses: [{ context: 'agent-review', state: 'success', description: 'steward and pre-PR review passed' }] }
  const failed = (names: string[]) => (sha: string) => ({ names: sha === HEAD ? names : ['typecheck'], runs: Object.fromEntries(names.map((n) => [n, { id: 7, url: 'u', attempt: 1, at: 0 }])) })
  const base = { dispatched: () => [] as any[], limited: () => false, owner: 'Erriccc' }
  const bot = (body: string, i = 0) => ({ user: { login: 'github-actions[bot]' }, body, created_at: new Date(now - (60 - i) * 6e4).toISOString() })
  // A failed PR: one retry dispatched, the retry marker comment written.
  let p = planCi({ ...base, openPrs: [pr()], checks: { [HEAD]: red }, comments: {}, failedOn: failed(['typecheck']) })
  assert.deepEqual(p.actions, [{ action: 'retry', pr: 40, sha: HEAD, attempt: 1, run: 7, wf: 'typecheck' }])
  assert.equal(p.posts.length, 1)
  assert.match(p.posts[0].body, new RegExp(`<!-- agent-ci-retry:retry sha=${HEAD} n=1 wf=typecheck -->`))
  // Once the marker is in the PR's comments the head is handled: one retry per head.
  p = planCi({ ...base, openPrs: [pr()], checks: { [HEAD]: red }, comments: { 40: [bot(p.posts[0].body)] }, failedOn: failed(['typecheck']) })
  assert.deepEqual(p.actions, []); assert.deepEqual(p.posts, [])
  // A green PR: the wrap-up, no retry, no comment; one per head.
  const wrapBase = { ...base, wrapUp: true, openPrs: [pr()], checks: { [HEAD]: green }, comments: {}, failedOn: failed([]), titleOf: () => 'Fix x' }
  p = planCi(wrapBase)
  assert.deepEqual([p.actions, p.posts], [[{ action: 'wrapup', pr: 40, sha: HEAD, attempt: 1 }], []], 'a green PR gets its wrap-up')
  p = planCi({ ...wrapBase, dispatched: () => [{ display_title: `Wrap-up pr-40 ${HEAD}` }] })
  assert.deepEqual(p.actions, [], 'a head already wrapped up gets none')
  p = planCi({ ...wrapBase, dispatchedAll: () => [{ display_title: `Wrap-up pr-40 ${HEAD}` }] })
  assert.deepEqual(p.actions, [], 'a wrap-up title past the newest dispatch page still counts')
  p = planCi({ ...wrapBase, wrapUp: false })
  assert.deepEqual(p.actions, [], 'no wrap-up line until the workflows that handle it are applied (OSBORN_SWEEP_WRAPUP)')
  p = planCi({ ...wrapBase, live: () => [{ display_title: 'Continue pr-40 try 1', event: 'workflow_dispatch' }] })
  assert.deepEqual(p.actions, [], 'a live issue-agent run for the PR holds it back')
  p = planCi({ ...wrapBase, openPrs: [pr({ head: { ref: 'feature/x', sha: HEAD, repo: { full_name: 'o/r' } } })] })
  assert.deepEqual(p.actions, [], 'not an agent PR')
  // A repeat failure: the check that failed on the last retry's head fails again on the fix's head -> the stop question, no dispatch.
  const prior = bot(`<!-- agent-ci-retry:retry sha=${OLD} n=1 wf=typecheck -->`)
  p = planCi({ ...base, openPrs: [pr()], checks: { [HEAD]: red }, comments: { 40: [prior] }, failedOn: failed(['typecheck']) })
  assert.deepEqual(p.actions, [])
  assert.match(p.posts[0].body, /^Question for owner: typecheck failed again on aaaaaaa/)
  assert.match(p.posts[0].body, new RegExp(`<!-- agent-ci-retry:stop sha=${HEAD} -->`))
  // Only another check failing is progress.
  p = planCi({ ...base, openPrs: [pr()], checks: { [HEAD]: red }, comments: { 40: [prior] }, failedOn: failed(['agent-tests']) })
  assert.deepEqual(p.actions.map((a) => [a.action, a.attempt]), [['retry', 2]])
  // A rate-limit-only failure is no try: its jobs are rerun, nothing is posted.
  p = planCi({ ...base, limited: () => true, openPrs: [pr()], checks: { [HEAD]: red }, comments: {}, failedOn: failed(['typecheck']) })
  assert.deepEqual(p.actions, [{ action: 'rerun', pr: 40, sha: HEAD, attempt: 1, run: 7, wf: 'typecheck' }]); assert.deepEqual(p.posts, [])
  // The cheap comment checks run before any run list is read: a handled head or a stop reads none.
  let reads = 0
  const counted = (sha: string, n: number) => (reads++, failed(['typecheck'])(sha))
  planCi({ ...base, openPrs: [pr()], checks: { [HEAD]: red }, comments: { 40: [bot(`<!-- agent-ci-retry:retry sha=${HEAD} n=1 wf=typecheck -->`)] }, failedOn: counted })
  planCi({ ...base, openPrs: [pr({ head: { ref: 'feature/x', sha: HEAD, repo: { full_name: 'o/r' } } })], checks: { [HEAD]: red }, comments: {}, failedOn: counted })
  assert.equal(reads, 0)
  // An iOS or watchOS build is named `build` (all three workflows): skipped before any run list is read.
  reads = 0
  planCi({ ...base, openPrs: [pr()], checks: { [HEAD]: { checkRuns: [run('build', 'failure')], statuses: [] } }, comments: {}, failedOn: counted })
  assert.equal(reads, 0, 'a red `build` reads no run list')
  // A rate-limit failure under 10 minutes old waits for the next pass.
  p = planCi({ ...base, limited: () => true, openPrs: [pr()], checks: { [HEAD]: red }, comments: {}, failedOn: (sha, n) => { const f = failed(['typecheck'])(sha); f.runs.typecheck.at = Date.now() - 60e3; return f } })
  assert.deepEqual(p.actions, [])
  // No retried check failed (an iOS build): no fix run. A fork and a non-agent branch get nothing.
  assert.deepEqual(planCi({ ...base, openPrs: [pr()], checks: { [HEAD]: red }, comments: {}, failedOn: failed([]) }).actions, [])
  assert.deepEqual(planCi({ ...base, openPrs: [pr({ head: { ref: 'auto/12-x', sha: HEAD, repo: { full_name: 'f/r' } } })], checks: { [HEAD]: red }, comments: {}, failedOn: failed(['typecheck']) }).actions, [])
  assert.deepEqual(planCi({ ...base, openPrs: [pr({ head: { ref: 'feature/x', sha: HEAD, repo: { full_name: 'o/r' } } })], checks: { [HEAD]: red }, comments: {}, failedOn: failed(['typecheck']) }).actions, [])
  // The stale pass acts once 55 minutes have passed since the last one, however late the cron run starts.
  const { staleDue, readStaleAt, staleAtMarker } = await import('../../scripts/issue-sweep.js')
  const T = Date.parse('2026-12-08T10:00:00Z')
  assert.equal(readStaleAt(`x\n${staleAtMarker(T)}`), T); assert.equal(readStaleAt('no marker'), 0)
  assert.equal(staleDue(0, T), true, 'no marker: act')
  assert.equal(readStaleAt(staleAtMarker(T + 3 * 3600e3), T), T, 'future marker clamps to now')
  assert.equal(readStaleAt('<!-- stale-at not json -->', T), T, 'corrupt marker counts as written now')
  assert.equal(readStaleAt(`<!-- stale-at ${JSON.stringify('garbage')} -->`, T), T, 'unparsable time counts as written now')
  assert.equal(readStaleAt(staleAtMarker(T - 60e3), T), T - 60e3, 'a past marker is kept')
  assert.equal(staleDue(T, T + 5 * 60e3), false); assert.equal(staleDue(T, T + 54 * 60e3), false)
  assert.equal(staleDue(T, T + 61 * 60e3), true, 'a late run still acts once')
  assert.ok(renderLedger({ ...ledger({ items: [], openPrs: [], mergedPrs: [], comments: {}, checks: {}, closing: new Map(), skip: [], decided: [], after: () => [] } as any), staleMarker: '<!-- stale-sweep {} -->', staleAtMarker: staleAtMarker(T) } as any, []).includes('stale-at'), 'the ledger body keeps the marker')
}

console.log('issue-sweep ok')
