// Sessions and background slots carry no credit lines (#696). Run: npx tsx agent/tests/no-credit-lines.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf-8')
const llm = read('claude-llm.ts')
assert.match(llm, /export const NO_CREDIT_SETTINGS = \{ attribution: \{ commit: '', pr: '', sessionUrl: false \} \}/, 'the no-credit flag settings')
assert.match(llm, /settingSources: \['project', 'user'\],\n\s+settings: NO_CREDIT_SETTINGS,/, 'the session query passes them')
assert.match(read('index.ts'), /settingSources: \['project', 'user'\] as any,\n\s+settings: NO_CREDIT_SETTINGS,/, 'background slots pass them')
assert.match(llm, /creditLineRefusal\(String\(toolInput\.command/, 'the PreToolUse Bash gate refuses credit lines in a commit')

import { creditLineRefusal } from '../src/credit-line-gate.js'
const cwd = process.cwd()
assert.ok(creditLineRefusal('git commit -m "fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>"', cwd), 'trailer refused')
assert.ok(creditLineRefusal('git add -A && git commit -m "x" -m "Generated with Claude Code"', cwd), 'footer refused')
assert.ok(creditLineRefusal('git commit -m "x https://claude.ai/code/session_abc"', cwd), 'session link refused')
assert.equal(creditLineRefusal('git commit -m "fix the parser"', cwd), null, 'clean commit passes')
assert.equal(creditLineRefusal('git commit -m "Co-Authored-By: Jo <jo@x.com>"', cwd), null, 'a human co-author passes')
assert.equal(creditLineRefusal('echo "Co-Authored-By: Claude <a@b.c>"', cwd), null, 'not a commit')
console.log('no-credit-lines: all assertions passed')
