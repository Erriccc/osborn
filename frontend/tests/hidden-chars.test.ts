// hidden-chars.ts must spell its pattern in \u escapes, never as the characters themselves (Trojan Source,
// GHSA-24fq-2mgr-jwj8): the literal form puts a right-to-left override into the source, so what a reviewer sees
// need not be what runs, and a formatter or an editor can silently change which characters the class covers.
// Run: npx tsx frontend/tests/hidden-chars.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { HIDDEN } from '../src/lib/hidden-chars'

const src = readFileSync(new URL('../src/lib/hidden-chars.ts', import.meta.url), 'utf8')
const raw = [...src].filter((c) => c.codePointAt(0)! > 0x7f || (c.codePointAt(0)! < 0x20 && c !== '\n' && c !== '\t'))
assert.deepEqual(raw.map((c) => 'U+' + c.codePointAt(0)!.toString(16)), [], 'the file carries no invisible characters of its own')

const has = (c: string) => new RegExp(HIDDEN.source, HIDDEN.flags.replace('g', '')).test(c)
for (const c of ['\u0000', '\u001f', '\u007f', '­', '؜', '​', '‏', '‪', '‮', '⁠', '﻿', '\u{e0001}'])
  assert.ok(has(c), `U+${c.codePointAt(0)!.toString(16)} is still caught`)
for (const c of ['a', ' ', 'é', '中', '’', '\u{1f600}'])
  assert.ok(!has(c), `${JSON.stringify(c)} is ordinary text and must pass through`)

console.log('hidden-chars ok')
