import assert from 'node:assert/strict'
import { parseLiveChecks, liveCheckRefusal, liveEligible, linkedIssue, claimedItems, proofComment, PROOF_MARKER } from '../../scripts/post-merge-check.js'

const body = [
  '## What changed',
  '<!-- Live check: /hidden | x | y -->',
  '- Library shows saved notes',
  '- Mic button tells the truth',
  'Live check: /library | open the first note | Saved notes',
  '',
  '## Tested',
  '- Live check: `/pricing` |  | Plans',
  'Refs #42',
].join('\n')
assert.deepEqual(parseLiveChecks(body), [
  { path: '/library', instruction: 'open the first note', expected: 'Saved notes' },
  { path: '/pricing', instruction: '', expected: 'Plans' },
], 'template comments never count; empty instruction allowed')
assert.deepEqual(claimedItems(body), ['Library shows saved notes', 'Mic button tells the truth'])
assert.deepEqual(claimedItems('## What changed\nOne sentence.\n## Why\nx'), ['One sentence.'])

assert.equal(liveCheckRefusal('/library'), null)
assert.equal(liveCheckRefusal('/library?tab=notes'), null)
for (const p of ['/settings', '/settings/keys', '/admin', '/Admin', '/api/token', '/%73ettings', '//evil.com', 'https://evil.com', '/a/../settings', '/p?show=apikey', '/dashboard?token=1'])
  assert.ok(liveCheckRefusal(p), `refuses ${p}`)

const merged = { merged_at: '2026-11-30T00:00:00Z', head: { repo: { full_name: 'Erriccc/osborn' } }, body: 'Live check: /pricing | | Plans' }
assert.ok(liveEligible(merged, 0))
assert.ok(!liveEligible({ ...merged, head: { repo: { full_name: 'someone/fork' } } }, 0), 'a fork PR never runs')
assert.ok(!liveEligible({ ...merged, head: { repo: null } }, 0), 'a deleted fork never runs')
assert.ok(!liveEligible(merged, Date.parse('2026-12-01T00:00:00Z')), 'older than the window')

assert.equal(linkedIssue({ head: { ref: 'auto/12-fix' }, body: 'Fixes #3' }), 12)
assert.equal(linkedIssue({ head: { ref: 'feat/x' }, body: 'see #9\nRefs #7' }), 7)
assert.equal(linkedIssue({ head: { ref: 'feat/x' }, body: 'nothing' }), null)

const pc = proofComment({ number: 5, head: { ref: 'auto/42-x' }, body: body.replace('Mic', 'ping @owner Mic') }, ['agent/src/index.ts'])
assert.ok(pc.startsWith(PROOF_MARKER))
assert.match(pc, /\*\*Prove on live\*\* \(#42\)/)
assert.match(pc, /- \[ \] Library shows saved notes/)
assert.match(pc, /Live check `\/library`: expects "Saved notes"/)
assert.match(pc, /prove from the voice session/)
assert.ok(!/@(?!​)/.test(pc), 'no live @mention')
assert.match(proofComment({ number: 6, body: '' }, []), /Question for owner/)
console.log('post-merge-check ok')
