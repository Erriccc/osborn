// Run: npx tsx agent/tests/hot-paths-eval.test.ts
// #846: hot-path ranking on a fixture store, and the eval set + replay.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.OSBORN_EMBED = '0'
const { openStore } = await import('../src/session-store.js')
const { hotPaths, formatHotPaths } = await import('../src/hot-paths.js')
const { replay, scoreCase, formatReplay, validateCases } = await import('../src/eval-replay.js')

// ── fixture store ──
const db = openStore(join(mkdtempSync(join(tmpdir(), 'osborn-hot-')), 'session.db'))
const ins = db.prepare(`INSERT INTO content (source, line_num, byte_offset, ts, msg_type, cwd, tool_name, blob) VALUES (?, 1, 0, NULL, ?, ?, ?, x'00')`)
const seq: [string, string, string?][] = [
  ['main', 'Read'], ['main', 'Grep'], ['main', 'Read'], ['main', 'Grep'], ['main', 'Task'],
  ['agent-aaaa1111', 'Read'], ['agent-aaaa1111', 'Edit'], ['main', 'Bash', '/other/project'],
]
for (const [s, t, cwd] of seq) ins.run(s, 'tool_use', cwd ?? '/proj', t)
ins.run('main', 'user', '/proj', null) // not a tool call
const all = hotPaths(db)
assert.equal(all.toolCalls, 8)
assert.deepEqual(all.tools[0], { name: 'Read', count: 3 })
assert.equal(all.delegations, 1)
assert.equal(all.subAgentRuns, 1)
assert.deepEqual(all.pairs[0], { name: 'Read → Grep', count: 2 }) // Grep → Read also 1; pairs never cross sources
assert.ok(!all.pairs.some(p => p.name === 'Task → Read'))
const scoped = hotPaths(db, { scope: '/proj' })
assert.equal(scoped.toolCalls, 7)
assert.ok(!scoped.tools.some(t => t.name === 'Bash'))
assert.equal(hotPaths(db, { top: 1 }).tools.length, 1)
assert.match(formatHotPaths(all), /Top tools[\s\S]*Read/)
db.close()

// ── eval set ──
const cases = validateCases(JSON.parse(readFileSync(join(import.meta.dirname, '../evals/failures.json'), 'utf-8')))
assert.ok(cases.length >= 20, `about 20 cases, got ${cases.length}`)
// redacted: no email, phone number, home path or real key in any case text
const text = JSON.stringify(cases)
assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.\w+/)
assert.doesNotMatch(text, /\/(home|Users)\/\w+/)
assert.doesNotMatch(text, /\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/)
assert.doesNotMatch(text, /sk-ant-api03-(?!EXAMPLE)/)

assert.equal(scoreCase({ id: 'x', source: 's', failure: 'f', input: 'i', mustMatch: ['hello'], mustNotMatch: ['bad'] }, 'Hello there'), true)
assert.equal(scoreCase({ id: 'x', source: 's', failure: 'f', input: 'i', mustNotMatch: ['bad'] }, 'so BAD'), false)
assert.throws(() => validateCases([{ id: 'a', source: 's', failure: 'f', input: 'i' }]), /no check/)
assert.throws(() => validateCases([{ id: 'a', source: 's', failure: 'f', input: 'i', mustMatch: ['('] }]))

// replay with a stub responder: the "after" prompt fixes the shh case and breaks the stop case
const respond = async (prompt: string, input: string) =>
  prompt === 'after' ? (input === 'shh' ? 'ok' : input.startsWith('Stop') ? 'let me also finish' : 'x') : (input === 'shh' ? 'A very long reply that goes on and on and on past the limit for a hush cue.' : input.startsWith('Stop') ? 'Stopping.' : 'x')
const rs = await replay(cases.filter(c => c.id === 'shh-cue' || c.id === 'stop-request'), 'before', 'after', respond)
assert.deepEqual(rs, [{ id: 'shh-cue', before: false, after: true }, { id: 'stop-request', before: true, after: false }])
const report = formatReplay(rs)
assert.match(report, /shh-cue\s+before FAIL\s+after pass\s+FIXED/)
assert.match(report, /stop-request\s+before pass\s+after FAIL\s+REGRESSED/)
assert.match(report, /fixed 1, regressed 1/)
console.log('hot-paths-eval: ok')
