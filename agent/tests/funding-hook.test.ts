// Funding hook tests (#572). Run: npx tsx agent/tests/funding-hook.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fundingPrompt, recordAnswer, shouldOffer } from '../src/funding-hook.js'

process.env.OSBORN_HOME = mkdtempSync(join(tmpdir(), 'funding-'))
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const osborn = { id: 'osborn', name: 'Osborn', url: 'https://github.com/sponsors/Erriccc' }

// First ask offers; a no is remembered, and so is any other answer.
assert.equal(shouldOffer('osborn'), true)
recordAnswer('osborn', 'no')
assert.equal(shouldOffer('osborn'), false)
assert.equal(shouldOffer('other'), true)
recordAnswer('other', 'later')
assert.equal(shouldOffer('other'), false)
assert.throws(() => recordAnswer('x', 'maybe' as any))
assert.throws(() => recordAnswer('__proto__', 'no'))
assert.equal(shouldOffer('constructor'), true)

// Same text across methods: the skill carries the exact prompt, the npm package carries the same link.
const skill = readFileSync(join(root, '.claude/skills/bug-reporter/SKILL.md'), 'utf8')
assert.ok(skill.includes(fundingPrompt(osborn)), 'skill text matches fundingPrompt')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
assert.equal(pkg.funding.url, osborn.url)
assert.ok(!JSON.stringify(pkg.scripts).includes('funding'), 'no install-time output')

// Maintainers open to paid work show it in the same prompt.
assert.ok(fundingPrompt({ ...osborn, openToWork: true }).includes('open to paid work'))
assert.ok(!fundingPrompt(osborn).includes('paid work'))
console.log('funding-hook: ok')
