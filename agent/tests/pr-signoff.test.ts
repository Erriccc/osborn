import assert from 'node:assert/strict'
import { signoff, writeSignoff, verdictOf, noTestChecks, SIGNOFF_MARKER } from '../../scripts/pr-signoff.js'

const body = (steward: string, reviewer: string, tested = 'npx tsx agent/tests/x.test.ts passed') =>
  `## What changed\n- a thing\n\n## Tested\n${tested}\n\n## Steward\n${steward}\n\n## Reviewer\n${reviewer}\n`
const code = ['agent/src/a.ts']

// signed off
const ok = signoff({ body: body('CLEAN: no duplicate, root cause was X', 'SHIP\nnone'), files: code })
assert.equal(ok.statuses.steward.state, 'success')
assert.equal(ok.statuses.reviewer.state, 'success')
assert.match(ok.statuses.steward.description, /CLEAN/)
assert.ok(ok.comment.startsWith(SIGNOFF_MARKER))
assert.match(ok.comment, /\*\*Steward:\*\* CLEAN/)
assert.match(ok.comment, /\*\*Reviewer:\*\* SHIP/)
assert.match(ok.comment, /\*\*Tests run:\*\* npx tsx agent\/tests\/x\.test\.ts passed/)
assert.match(ok.comment, /\*\*Not run live:\*\* nothing listed/)
for (const v of ['REFACTORED', 'BLOCK-resolved']) {
  assert.equal(signoff({ body: body(`${v} reuse note`, 'SHIP'), files: code }).statuses.steward.state, 'success', v)
}

// missing sections
const none = signoff({ body: '## What changed\nx\n', files: code })
assert.equal(none.statuses.steward, null)
assert.equal(none.statuses.reviewer, null)
assert.match(none.comment, /missing: the PR body has no verdict line/)
assert.match(none.comment, /not stated in the PR body/)

// blocking verdicts
const blocked = signoff({ body: body('BLOCK duplicates foo()', 'FIX FIRST\n1 BLOCKER'), files: code })
assert.equal(blocked.statuses.steward.state, 'failure')
assert.equal(blocked.statuses.reviewer.state, 'failure')
assert.match(blocked.comment, /FIX FIRST \(not signed off\)/)
assert.equal(signoff({ body: body('CLEAN', 'fix first'), files: code }).statuses.reviewer.state, 'failure')
assert.equal(signoff({ body: body('CLEAN', 'OPEN: 1 MAJOR'), files: code }).statuses.reviewer.state, 'failure')

// CRLF
const crlf = signoff({ body: body('CLEAN root', 'SHIP\nnone').replace(/\n/g, '\r\n'), files: code })
assert.equal(crlf.statuses.steward.state, 'success')
assert.equal(crlf.statuses.reviewer.state, 'success')
assert.ok(!crlf.comment.includes('\r'))

// template comments are not a verdict
const tmpl = signoff({
  body: body('<!-- CLEAN | REFACTORED | BLOCK-resolved -->', '<!-- SHIP | FIX FIRST -->'),
  files: code,
})
assert.equal(tmpl.statuses.steward, null)
assert.equal(tmpl.statuses.reviewer, null)

// the pre-pr-reviewer's own words
assert.equal(signoff({ body: body('CLEAN', 'ship\nOPEN: 0 BLOCKER, 0 MAJOR, 0 MINOR'), files: code }).statuses.reviewer.state, 'success')
assert.equal(signoff({ body: body('CLEAN', '**Verdict:** ship'), files: code }).statuses.reviewer.state, 'success')
assert.equal(signoff({ body: body('CLEAN', 'fix first\nOPEN: 1 BLOCKER'), files: code }).statuses.reviewer.state, 'failure')
assert.equal(signoff({ body: body('CLEAN', 'do not ship'), files: code }).statuses.reviewer.state, 'failure')

// OPEN counts decide, as agent-review.yml does: MINOR alone passes, BLOCKER or MAJOR fails
const rv = (r: string) => signoff({ body: body('CLEAN', r), files: code }).statuses.reviewer.state
assert.equal(rv('OPEN: 0 BLOCKER, 0 MAJOR, 0 MINOR'), 'success')
assert.equal(rv('OPEN: 0 BLOCKER, 0 MAJOR, 2 MINOR'), 'success')
assert.equal(rv('ship\nOPEN: 0 BLOCKER, 0 MAJOR, 2 MINOR'), 'success')
assert.equal(rv('OPEN: 0 BLOCKER, 1 MAJOR, 0 MINOR'), 'failure')
assert.equal(rv('ship\nOPEN: 1 BLOCKER, 0 MAJOR, 0 MINOR'), 'failure')

// copied text cannot ping a user; a bulleted Live check line stays out of Tests run
const ping = signoff({ body: body('CLEAN', 'ship\nthanks @someone'), files: code }).comment
assert.doesNotMatch(ping, /@someone/)
assert.doesNotMatch(signoff({ body: body('CLEAN', 'ship', 'ran x\n- [ ] Live check: / | a | b'), files: code }).comment.split('**Not run live:**')[0], /Live check/)

// the template's own Live check placeholder is not a live check
assert.match(signoff({ body: body('CLEAN', 'ship') + '\n## Tested\n<!-- Live check: <path> | x | y -->\n', files: code }).comment, /Not run live:\*\* nothing listed/)

// verdict only at line start
assert.equal(verdictOf('this is CLEAN').verdict, '')
assert.equal(verdictOf('CLEANUP done').verdict, '')
assert.equal(verdictOf('').good, false)

// no test checks for .github-only PRs
assert.equal(noTestChecks(['.github/pull_request_template.md', '.github/workflow-proposals/x.yml']), true)
assert.equal(noTestChecks(['.github/workflows/ci.yml']), false)
assert.equal(noTestChecks(['.github/a.md', 'agent/src/a.ts']), false)
assert.equal(noTestChecks([]), false)
const docs = signoff({ body: body('CLEAN', 'SHIP', ''), files: ['.github/pull_request_template.md'] })
assert.equal(docs.docsOnly, true)
assert.match(docs.comment, /none stated: this PR changes only/)
// the author's own Tested text is never replaced
const docsTested = signoff({ body: body('CLEAN', 'SHIP', 'pre-pr-gate.test.ts passed'), files: ['.github/pull_request_template.md'] })
assert.match(docsTested.comment, /Tests run:\*\* pre-pr-gate\.test\.ts passed/)
// MINOR alone passes, even after fix first; a lowercase steward verdict counts
assert.equal(signoff({ body: body('CLEAN', 'fix first\nOPEN: 0 BLOCKER, 0 MAJOR, 2 MINOR'), files: code }).statuses.reviewer.state, 'success')
assert.equal(signoff({ body: body('clean', 'ship'), files: code }).statuses.steward.state, 'success')
// a BLOCK line that says clean or refactored is still a BLOCK
assert.equal(signoff({ body: body('BLOCK: writer refactored foo()', 'ship'), files: code }).statuses.steward.state, 'failure')
assert.equal(signoff({ body: body('BLOCK — not clean yet', 'ship'), files: code }).statuses.steward.state, 'failure')

// Live check lines
const live = signoff({
  body: body('CLEAN', 'SHIP', 'unit tests passed\nLive check: / | open | Osborn\n- Verify: run the call by hand'),
  files: code,
})
assert.match(live.comment, /\*\*Not run live:\*\* \n- Live check: \/ \| open \| Osborn\n- Verify: run the call by hand/)
const testsLine = live.comment.split('\n').find((l) => l.startsWith('**Tests run:**'))!
assert.doesNotMatch(testsLine, /Live check/)

// writeSignoff
const pr = { number: 7, body: body('CLEAN', 'SHIP'), head: { sha: 'abc123' } }
const run = (comments: any[], p: any = pr) => {
  const calls: any[] = []
  const msg = writeSignoff(p, code, comments, ((method: string, path: string, b: any) => { calls.push({ method, path, body: b }) }) as any)
  return { calls, msg }
}
const statusCalls = (calls: any[]) => calls.filter((c) => /\/statuses\/abc123$/.test(c.path))
const expected = signoff({ body: pr.body, files: code }).comment

const created = run([])
const posts = created.calls.filter((c) => /\/issues\/7\/comments$/.test(c.path))
assert.equal(posts.length, 1)
assert.equal(posts[0].body.body, expected)
assert.match(created.msg, /comment created/)
assert.deepEqual(statusCalls(created.calls).map((c) => c.body.context).sort(), ['reviewer', 'steward'])

const updated = run([{ id: 55, body: SIGNOFF_MARKER + '\nold', user: { login: 'github-actions[bot]' } }])
const patches = updated.calls.filter((c) => c.method === 'PATCH')
assert.equal(patches.length, 1)
assert.match(patches[0].path, /\/issues\/comments\/55$/)
assert.match(updated.msg, /comment updated/)

const same = run([{ id: 55, body: expected, user: { login: 'github-actions[bot]' } }])
assert.equal(same.calls.filter((c) => /comments/.test(c.path)).length, 0)
assert.match(same.msg, /comment unchanged/)
assert.equal(statusCalls(same.calls).length, 2)

const human = run([{ id: 56, body: SIGNOFF_MARKER + '\nforged', user: { login: 'someone', type: 'Bot' } }])
assert.equal(human.calls.filter((c) => c.method === 'PATCH').length, 0)

const failing = run([], { ...pr, body: body('BLOCK x', 'FIX FIRST') })
assert.ok(statusCalls(failing.calls).every((c) => c.body.state === 'failure'))
assert.equal(statusCalls(run([], { ...pr, body: '## What changed\nx\n' }).calls).length, 0)

console.log('pr-signoff ok')
