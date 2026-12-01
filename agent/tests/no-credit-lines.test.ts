// Sessions carry no credit lines (#696). Run: npx tsx agent/tests/no-credit-lines.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NO_CREDIT_LINES_SETTINGS } from '../src/no-credit-lines.js'

const a = NO_CREDIT_LINES_SETTINGS.attribution
assert.equal(a.commit, '')
assert.equal(a.pr, '')
assert.equal(a.sessionUrl, false)

const src = readFileSync(new URL('../src/claude-llm.ts', import.meta.url), 'utf-8')
assert.match(src, /settings: NO_CREDIT_LINES_SETTINGS,/, 'the session query must pass the flag settings')
console.log('no-credit-lines: all assertions passed')
