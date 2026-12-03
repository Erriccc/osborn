// worker-sync (#883): copies roles/skills as regular files only, replaces stale ones, accepts only a full sha.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-ignore plain .mjs script
import { isPin, protectWorker, syncClaude, syncPrompts } from '../../scripts/worker-sync.mjs'

assert.equal(isPin('a'.repeat(40)), true)
assert.equal(isPin('main'), false)
assert.equal(isPin('abc123'), false)
assert.equal(isPin('A'.repeat(40)), false)
assert.equal(isPin(undefined), false)

const root = mkdtempSync(join(tmpdir(), 'ws-test-'))
const src = join(root, 'src')
const dest = join(root, 'dest')
mkdirSync(join(src, 'agents'), { recursive: true })
mkdirSync(join(src, 'skills', 'x'), { recursive: true })
mkdirSync(join(src, 'hooks'), { recursive: true })
writeFileSync(join(src, 'agents', 'writer.md'), 'W')
writeFileSync(join(src, 'agents', 'steward.md'), 'S')
writeFileSync(join(src, 'skills', 'x', 'SKILL.md'), 'K')
writeFileSync(join(src, 'hooks', 'evil.sh'), 'nope')
writeFileSync(join(root, 'secret.txt'), 'outside')
symlinkSync(join(root, 'secret.txt'), join(src, 'agents', 'link.md'))

// A stale agent in the worker must not survive the sync.
mkdirSync(join(dest, 'agents'), { recursive: true })
writeFileSync(join(dest, 'agents', 'stale.md'), 'old')

const r = syncClaude(src, join(dest))
assert.deepEqual(r.agents, ['steward', 'writer'])
assert.equal(r.skipped, 1)
assert.equal(r.copied, 3)
assert.equal(readFileSync(join(dest, 'skills', 'x', 'SKILL.md'), 'utf8'), 'K')
assert.equal(existsSync(join(dest, 'agents', 'stale.md')), false)
assert.equal(existsSync(join(dest, 'agents', 'link.md')), false)
assert.equal(existsSync(join(dest, 'hooks')), false, 'only agents and skills are synced')
assert.deepEqual(readdirSync(join(dest, 'agents')).sort(), ['steward.md', 'writer.md'])

// The roles read agent/src/prompts/<name>.md: those are synced too (md files only).
const psrc = join(root, 'psrc')
const pdest = join(root, 'pdest')
mkdirSync(join(psrc, 'agent', 'src', 'prompts'), { recursive: true })
writeFileSync(join(psrc, 'agent', 'src', 'prompts', 'steward.md'), 'P')
writeFileSync(join(psrc, 'agent', 'src', 'prompts', 'x.ts'), 'no')
const pr = syncPrompts(psrc, pdest)
assert.equal(pr.copied, 1)
assert.equal(pr.skipped, 1)
assert.deepEqual(readdirSync(join(pdest, 'agent', 'src', 'prompts')), ['steward.md'])

// A worker that tracks a synced path is refused; otherwise the copies are excluded from git.
const wk = join(root, 'wk')
mkdirSync(wk)
execFileSync('git', ['init', '-q', wk])
mkdirSync(join(wk, '.claude', 'agents'), { recursive: true })
writeFileSync(join(wk, '.claude', 'agents', 'own.md'), 'mine')
writeFileSync(join(wk, 'x.txt'), 'x')
execFileSync('git', ['-C', wk, 'add', '-A'])
assert.throws(() => protectWorker(wk), /already tracks/)
execFileSync('git', ['-C', wk, 'rm', '-q', '-r', '--cached', '.claude'])
protectWorker(wk)
assert.match(readFileSync(join(wk, '.git', 'info', 'exclude'), 'utf8'), /\/\.claude\/agents\//)

console.log('worker-sync.test: ok')
