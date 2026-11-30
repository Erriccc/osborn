// #720: the interruption context reads only the tail of the session JSONL, and OSBORN_INTERRUPTION_MODE parses.
// Run: npx tsx agent/tests/interrupt-ctx-tail.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSessionHistory, projectPathToSlug } from '../src/session-access.js'
import { parseInterruptionMode } from '../src/env-keys.js'

const dir = mkdtempSync(join(tmpdir(), 'tail-'))
const project = '/work/proj'
mkdirSync(join(dir, 'projects', projectPathToSlug(project)), { recursive: true })
const file = join(dir, 'projects', projectPathToSlug(project), 's.jsonl')
const read = (lastN: number, sessionId = 's') => readSessionHistory(sessionId, project, { lastN, types: ['assistant'], claudeDir: dir })
const asst = (i: number) => JSON.stringify({ type: 'assistant', uuid: `a${i}`, message: { role: 'assistant', content: [{ type: 'text', text: `msg ${i}` }] } })
const user = (i: number) => JSON.stringify({ type: 'user', uuid: `u${i}`, message: { role: 'user', content: `pad ${'x'.repeat(2000)} ${i}` } })
const lines: string[] = []
for (let i = 0; i < 300; i++) { lines.push(user(i)); if (i % 30 === 0) lines.push(asst(i)) }
writeFileSync(file, lines.join('\n') + '\n')

// ~600 KB file; the 5th-last assistant message sits ~300 KB from the end, past the first 256 KB window.
const tail = read(5)
assert.deepEqual(tail.map(m => m.text), ['msg 150', 'msg 180', 'msg 210', 'msg 240', 'msg 270'], 'window grows until five assistant messages are found')
const full = readSessionHistory('s', project, { types: ['assistant'], claudeDir: dir })
assert.deepEqual(tail.map(m => m.uuid), full.slice(-5).map(m => m.uuid), 'tail read matches the full parse')
const all = read(50)
assert.equal(all.length, 10, 'whole file read when fewer matches exist')
assert.equal(all[0].text, 'msg 0', 'first line is not lost when the window reaches offset 0')
assert.deepEqual(read(3, 'missing'), [])
rmSync(dir, { recursive: true })

assert.equal(parseInterruptionMode(undefined), 'vad')
assert.equal(parseInterruptionMode('vad'), 'vad')
assert.equal(parseInterruptionMode('adaptive'), undefined)
assert.equal(parseInterruptionMode(' Adaptive '), undefined)
console.log('ok interrupt-ctx-tail')
