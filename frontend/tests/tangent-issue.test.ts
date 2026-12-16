// #884: the issue a parked tangent files has Decisions, Open questions and Running, scrubbed.
// Run: cd frontend && npx --yes tsx tests/tangent-issue.test.ts
import assert from 'node:assert/strict'
import { buildTangentContent } from '../src/lib/github-issue-mirror'
import { cleanItem, mayFile } from '../src/lib/follow-through'
import { securityScreen } from '../src/lib/security-hold'
const securityHeld = async (items: any[], deps?: any) => { const { held, unjudged } = await securityScreen(items, deps); return new Set([...held, ...unjudged]) }

const raw = {
  key: 'abcdef012345', kind: 'tangent', text: 'why is the disk full', source: 'inferred', origin: 'system',
  snapshot: { decisions: ['Use prune, not resize'], openQuestions: ['Which volume? ping me at a@b.com'], running: ['researcher: ghp_abcdefghijklmnopqrstuvwxyz0123456789 diagnosis'] },
}
const item = cleanItem(raw)!
assert.ok(item, 'cleaned')
const { title, body } = buildTangentContent(item)
assert.ok(title.startsWith('[parked] '))
for (const h of ['## Decisions', '## Open questions', '## Running']) assert.ok(body.includes(h), h)
assert.ok(body.includes('Use prune, not resize'))
assert.ok(!body.includes('a@b.com') && !body.includes('ghp_abcdef'), 'scrubbed')
assert.equal(cleanItem({ ...raw, snapshot: undefined }), null, 'no snapshot, no item')
assert.equal(cleanItem({ ...raw, snapshot: { decisions: [], openQuestions: [], running: [] } }), null, 'empty snapshot')
assert.equal(mayFile(item, false), true, 'public repo ok')
const sec = cleanItem({ ...raw, snapshot: { ...raw.snapshot, decisions: ['rotate the leaked api key'] } })!
securityHeld([sec], { classify: async () => '1: SAFE' }).then((h) => {
  assert.ok(h.has(sec.key), 'security held')
  console.log('ok')
})
