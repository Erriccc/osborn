// Sessions and background slots carry no credit lines (#696). Run: npx tsx agent/tests/no-credit-lines.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf-8')
const llm = read('claude-llm.ts')
assert.match(llm, /export const NO_CREDIT_SETTINGS = \{ attribution: \{ commit: '', pr: '', sessionUrl: false \} \}/, 'the no-credit flag settings')
assert.match(llm, /settingSources: \['project', 'user'\],\n(?:\s+plugins: OSBORN_PLUGINS,\n)?\s+settings: NO_CREDIT_SETTINGS,/, 'the session query passes them')
assert.match(read('index.ts'), /settingSources: \['project', 'user'\] as any,\n(?:\s+plugins: OSBORN_PLUGINS,\n)?\s+settings: NO_CREDIT_SETTINGS,/, 'background slots pass them')
console.log('no-credit-lines: all assertions passed')
