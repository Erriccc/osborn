// Sessions carry no credit lines (#696). Run: npx tsx agent/tests/no-credit-lines.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/claude-llm.ts', import.meta.url), 'utf-8')
assert.match(src, /settings: \{ attribution: \{ commit: '', pr: '', sessionUrl: false \} \},/, 'the session query must pass the no-credit flag settings')
console.log('no-credit-lines: all assertions passed')
