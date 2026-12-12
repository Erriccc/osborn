// Run: cd frontend && npx --yes tsx tests/recent-talk.test.ts
// recentTalk (#575): the user's last turns, newest kept, capped by characters and turns.
import assert from 'node:assert/strict'
import { recentTalk } from '../src/lib/recent-talk'

const u = (content: string) => ({ role: 'user', content })

assert.equal(recentTalk([]), '')
assert.equal(recentTalk([{ role: 'assistant', content: 'hi' }, u('  '), u(' one ')]), 'one')

// 20-turn limit: only the newest 20 user turns are used.
const many = Array.from({ length: 25 }, (_, i) => u(`t${i}`))
const lines = recentTalk(many).split('\n')
assert.equal(lines.length, 20)
assert.equal(lines[0], 't5')
assert.equal(lines[19], 't24')

// Character cap: older turns drop first, the newest stay whole.
const out = recentTalk([u('a'.repeat(30)), u('b'.repeat(30)), u('c'.repeat(30))], 70)
assert.equal(out, `${'b'.repeat(30)}\n${'c'.repeat(30)}`)

// A last turn longer than the cap falls back to its tail.
const long = recentTalk([u('early'), u('x'.repeat(10) + 'tail')], 8)
assert.equal(long, 'xxxxtail'.slice(-8))
assert.ok(long.length <= 8)

console.log('PASS recent-talk')
