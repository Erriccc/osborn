// worker-sync (#883): copies roles/skills as regular files only, replaces stale ones, accepts only a full sha.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-ignore plain .mjs script
import { isPin, protectWorker, syncPaths } from '../../scripts/worker-sync.mjs'

assert.equal(isPin('a'.repeat(40)), true)
assert.equal(isPin('main'), false)
assert.equal(isPin('abc123'), false)
assert.equal(isPin('A'.repeat(40)), false)
assert.equal(isPin(undefined), false)

const root = mkdtempSync(join(tmpdir(), 'ws-test-'))
const src = join(root, 'src')
const dest = join(root, 'dest')
const put = (base: string, rel: string, body: string) => {
  mkdirSync(join(base, rel, '..'), { recursive: true })
  writeFileSync(join(base, rel), body)
}
put(src, '.claude/agents/pre-pr-reviewer.md', 'Read `agent/plugin/agents/writer.md`')
put(src, '.claude/skills/osborn-ops/SKILL.md', 'ops')
put(src, '.claude/hooks/evil.sh', 'nope')
put(src, 'agent/plugin/agents/writer.md', 'W')
put(src, 'agent/plugin/skills/x/SKILL.md', 'K')
put(src, 'agent/plugin/.claude-plugin/plugin.json', '{}')
put(src, 'agent/plugin/hooks/chain.py', 'nope')
put(src, 'agent/src/prompts/steward.md', 'nope')
writeFileSync(join(root, 'secret.txt'), 'outside')
symlinkSync(join(root, 'secret.txt'), join(src, 'agent/plugin/agents/link.md'))

// A stale agent in the worker must not survive the sync.
put(dest, 'agent/plugin/agents/stale.md', 'old')

const r = syncPaths(src, dest)
assert.deepEqual(r.agents, ['pre-pr-reviewer', 'writer'])
assert.equal(r.skipped, 1)
assert.equal(r.copied, 4)
assert.equal(readFileSync(join(dest, 'agent/plugin/skills/x/SKILL.md'), 'utf8'), 'K')
assert.equal(existsSync(join(dest, 'agent/plugin/agents/stale.md')), false)
assert.equal(existsSync(join(dest, 'agent/plugin/agents/link.md')), false)
for (const no of ['.claude/skills', '.claude/hooks', 'agent/plugin/hooks', 'agent/src']) assert.equal(existsSync(join(dest, no)), false, `${no} is not synced`)

// Every path a synced role points at must exist in the worker.
for (const f of readdirSync(join(dest, '.claude/agents'))) {
  for (const m of readFileSync(join(dest, '.claude/agents', f), 'utf8').matchAll(/`(agent\/plugin\/[^`]+)`/g)) assert.ok(existsSync(join(dest, m[1])), m[1])
}

// The real repo's synced roles must point only at files the sync copies.
{
  const real = join(root, 'real')
  const repo = join(import.meta.dirname, '..', '..')
  const rr = syncPaths(repo, real)
  assert.ok(rr.agents.length > 0)
  for (const f of readdirSync(join(real, '.claude/agents'))) {
    for (const m of readFileSync(join(real, '.claude/agents', f), 'utf8').matchAll(/`(agent\/plugin\/[^`]+)`/g)) assert.ok(existsSync(join(real, m[1])), `${f}: ${m[1]}`)
  }
}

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
protectWorker(wk)
assert.equal(readFileSync(join(wk, '.git', 'info', 'exclude'), 'utf8').split('/.claude/agents/').length, 2, 'no duplicate exclude lines')
assert.throws(() => protectWorker(join(root, 'notgit')), /not a git checkout/)
assert.match(readFileSync(join(wk, '.git', 'info', 'exclude'), 'utf8'), /\/\.claude\/agents\//)

console.log('worker-sync.test: ok')
