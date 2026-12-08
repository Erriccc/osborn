import assert from 'node:assert/strict'
import * as S from '../../scripts/issue-sweep.js'

const OWNER: string = (S as any).OWNER ?? 'Erriccc'
const BOT = 'github-actions[bot]'
const now = Date.parse('2026-11-24T00:00:00Z')
const d = (n: number) => new Date(now - n * 864e5).toISOString()
const issue = (number: number, title: string) => ({ number, title, created_at: d(9), updated_at: d(9), comments: 0, labels: [] })
const c = (login: string, body: string, at: number) => ({ user: { login }, body, created_at: d(at) })
const L = (o: any) => S.ledger({ items: [], openPrs: [], ...o })
const itemsOf = (l: any, n: number) => l.leftovers.find((x: any) => x.number === n)?.items
const all = (l: any) => JSON.stringify(l.leftovers)

// Baseline: issue comment only.
const base = L({ items: [issue(23, 'Has leftovers')], mergedPrs: [{ number: 30, title: 't', body: 'Refs #23', merged_at: d(2) }],
  comments: { 23: [c(BOT, 'Not done:\n- [ ] from issue', 3)] } })
assert.deepEqual(itemsOf(base, 23), ['from issue'])

// (a) merged PR body, deduplicated against the issue comment.
const a = L({ items: [issue(23, 'Has leftovers')],
  mergedPrs: [{ number: 30, title: 't', body: 'Refs #23\n\n## Not done\n- [ ] from body\n- [ ] from issue\n- [x] ticked', merged_at: d(2) }],
  comments: { 23: [c(BOT, 'Not done:\n- [ ] from issue', 3)] } })
const ai = itemsOf(a, 23)
assert.ok(ai.includes('from body') && ai.includes('from issue'))
assert.equal(ai.filter((x: string) => x === 'from issue').length, 1, 'deduplicated')
assert.ok(!ai.includes('ticked'))

// (b) merged PR's last bot hand-off comment.
const b = L({ items: [issue(23, 'Has leftovers')],
  mergedPrs: [{ number: 30, title: 't', body: 'Refs #23', merged_at: d(2) }],
  comments: { 23: [c(BOT, 'Not done:\n- [ ] from issue', 3)],
    30: [c(BOT, 'Not done:\n- [ ] early handoff', 4), c(BOT, 'Hand-off\nNot done:\n- [ ] late handoff\n- [ ] from issue', 1)] } })
const bi = itemsOf(b, 23)
assert.ok(bi.includes('late handoff'), 'last hand-off read')
assert.ok(!bi.includes('early handoff'), 'only the last hand-off')
assert.equal(bi.filter((x: string) => x === 'from issue').length, 1)

// (c) merged PR with no linked issue is listed by PR number.
const cc = L({ mergedPrs: [{ number: 77, title: 'Solo', body: '## Not done\n- [ ] orphan item', merged_at: d(1) }], comments: {} })
assert.ok(all(cc).includes('orphan item'), all(cc))
assert.ok(all(cc).includes('77'))
const none = L({ mergedPrs: [{ number: 78, title: 'Clean', body: '## Not done\n- [x] all done', merged_at: d(1) }], comments: {} })
assert.ok(!all(none).includes('78'), 'nothing unticked, nothing listed')

// (d) owner comment carried from a merged PR is read; strangers are not.
const dd = L({ items: [issue(23, 'Has leftovers')], mergedPrs: [{ number: 30, title: 't', body: 'Refs #23', merged_at: d(2) }],
  comments: { 23: [c(OWNER, 'Not done (carried from merged PR #30)\n- [ ] carried item', 1)] } })
assert.ok(itemsOf(dd, 23)?.includes('carried item'))
const stranger = L({ items: [issue(23, 'Has leftovers')], mergedPrs: [{ number: 30, title: 't', body: 'Refs #23', merged_at: d(2) }],
  comments: { 23: [c('stranger', 'Not done (carried from merged PR #30)\n- [ ] spam item', 1)] } })
assert.ok(!all(stranger).includes('spam item'))

console.log('ledger-leftovers ok')
