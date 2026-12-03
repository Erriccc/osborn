// Run: cd frontend && npx tsx tests/streamer-page.test.ts
import assert from 'node:assert'
import { applyEdit, cleanItems, isSlug, parseItemRef, prNamesIssue, statusOf, MAX_ITEMS, type PageItem } from '../src/lib/streamer-page'

assert.deepEqual(parseItemRef('a/b#12'), { repo: 'a/b', number: 12 })
assert.deepEqual(parseItemRef('https://github.com/a/b/pull/7'), { repo: 'a/b', number: 7 })
assert.equal(parseItemRef('nope'), null)
assert.equal(parseItemRef('a/b#0'), null)
assert.equal(parseItemRef('a b/c#1'), null)
assert.ok(isSlug('my-stream') && !isSlug('-x') && !isSlug('Up') && !isSlug('ab'))

// Add five, reorder, remove.
let items: PageItem[] = []
for (let n = 1; n <= 5; n++) items = applyEdit(items, { op: 'add', ref: `a/b#${n}`, note: `n${n}` })!
assert.deepEqual(items.map((i) => i.number), [1, 2, 3, 4, 5])
items = applyEdit(items, { op: 'move', ref: 'a/b#4', position: 0 })! // "put #4 first"
assert.deepEqual(items.map((i) => i.number), [4, 1, 2, 3, 5])
items = applyEdit(items, { op: 'remove', ref: 'a/b#2' })!
assert.deepEqual(items.map((i) => i.number), [4, 1, 3, 5])
assert.equal(applyEdit(items, { op: 'add', ref: 'A/B#4' }), null, 'repeat (case-insensitive) is refused')
assert.equal(applyEdit(items, { op: 'remove', ref: 'a/b#99' }), null)
assert.equal(applyEdit(items, { op: 'note', ref: 'a/b#1', note: 'x'.repeat(500) })![1].note.length, 200)

// Stored junk is cleaned, order kept, repeats dropped, cap held.
assert.deepEqual(cleanItems([{ repo: 'a/b', number: 1 }, { repo: 'bad', number: 2 }, { repo: 'a/b', number: 1 }, null, { repo: 'a/b', number: 2.5 }]).map((i) => i.number), [1])
assert.equal(cleanItems(Array.from({ length: 80 }, (_, i) => ({ repo: 'a/b', number: i + 1 }))).length, MAX_ITEMS)

// Status.
const f = { isPr: false, state: 'open' as const, merged: false, claimed: false }
assert.equal(statusOf(f), 'open')
assert.equal(statusOf({ ...f, claimed: true }), 'claimed')
assert.equal(statusOf({ ...f, claimed: true, openPr: { number: 9 } }), 'in review')
assert.equal(statusOf({ ...f, state: 'closed' }), 'closed')
assert.equal(statusOf({ ...f, isPr: true }), 'in review')
assert.equal(statusOf({ ...f, isPr: true, state: 'closed', merged: true }), 'merged')
assert.equal(statusOf({ ...f, isPr: true, state: 'closed' }), 'closed')
assert.ok(prNamesIssue({ head: 'auto/563-x', body: null }, 563))
assert.ok(!prNamesIssue({ head: 'auto/5630-x', body: null }, 563))
assert.ok(prNamesIssue({ head: 'x', body: 'Closes on proof: #1\nRefs #563' }, 563))
assert.ok(!prNamesIssue({ head: 'x', body: 'Refs #5630' }, 563))
console.log('streamer-page: ok')
