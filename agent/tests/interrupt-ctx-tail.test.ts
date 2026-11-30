// #720: the interruption context reads only the tail of the session JSONL, and OSBORN_INTERRUPTION_MODE parses.
// Run: npx tsx agent/tests/interrupt-ctx-tail.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readJsonlTail } from '../src/session-access.js'
import { parseInterruptionMode } from '../src/env-keys.js'

const dir = mkdtempSync(join(tmpdir(), 'tail-'))
const file = join(dir, 's.jsonl')
const asst = (i: number) => JSON.stringify({ type: 'assistant', uuid: `a${i}`, message: { role: 'assistant', content: [{ type: 'text', text: `msg ${i}` }] } })
const user = (i: number) => JSON.stringify({ type: 'user', uuid: `u${i}`, message: { role: 'user', content: `pad ${'x'.repeat(2000)} ${i}` } })
const lines: string[] = []
for (let i = 0; i < 300; i++) { lines.push(user(i)); if (i % 30 === 0) lines.push(asst(i)) }
writeFileSync(file, lines.join('\n') + '\n')

const small = readJsonlTail(file, { lastN: 3, types: ['assistant'], startBytes: 4096 })
assert.equal(small.length, 3, 'window grows until three assistant messages are found')
assert.equal(small[2].text, 'msg 270')
const all = readJsonlTail(file, { lastN: 50, types: ['assistant'], startBytes: 4096 })
assert.equal(all.length, 10, 'whole file read when fewer matches exist')
assert.equal(all[0].text, 'msg 0', 'first line is not lost when the window reaches offset 0')
assert.deepEqual(readJsonlTail(join(dir, 'missing.jsonl'), { lastN: 3 }), [])
rmSync(dir, { recursive: true })

assert.equal(parseInterruptionMode(undefined), 'vad')
assert.equal(parseInterruptionMode('vad'), 'vad')
assert.equal(parseInterruptionMode('adaptive'), undefined)
assert.equal(parseInterruptionMode('off'), false)
console.log('ok interrupt-ctx-tail')
