// Plugin chain hooks: a writer finish owes tester, steward and reviewer; the Stop hook blocks at most 3 times;
// OSBORN_RUNTIME=1 is silent. Run with `npx tsx agent/tests/plugin-chain.test.ts`.
import assert from 'node:assert'
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROLES, ROLE_NAMES } from '../src/agent-store.js'

const CHAIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'hooks', 'chain.py')
const session = `t${Date.now()}`
function run(event: string, input: object, env: Record<string, string> = {}) {
  const r = spawnSync('python3', ['-I', CHAIN, event], { input: JSON.stringify({ session_id: session, ...input }), encoding: 'utf-8', env: { PATH: process.env.PATH, ...env } })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

assert.match(run('session-start', {}).out, /DIVISION OF LABOR/)
assert.equal(run('session-start', {}, { OSBORN_RUNTIME: '1' }).out, '')

const quiet = run('post-tool', { tool_input: { subagent_type: 'writer' } }, { OSBORN_RUNTIME: '1' })
assert.deepEqual([quiet.code, quiet.out, quiet.err], [0, '', ''], 'silent under the Osborn runtime')
assert.equal(run('stop', {}, { OSBORN_RUNTIME: '1' }).code, 0)
assert.equal(run('stop', {}).code, 0, 'nothing owed yet')

const w = run('post-tool', { tool_input: { subagent_type: 'writer' } })
assert.equal(w.code, 0)
const ctx = JSON.parse(w.out).hookSpecificOutput
assert.equal(ctx.hookEventName, 'PostToolUse')
assert.match(ctx.additionalContext, /tester/)
assert.match(ctx.additionalContext, /steward/)
assert.doesNotMatch(ctx.additionalContext, /^---/, 'frontmatter is not printed')

run('post-tool', { tool_input: { subagent_type: 'tester' } })
// A plugin-namespaced writer owes the same chain (#868).
{
  const pre = `p${Date.now()}`
  const r = spawnSync('python3', ['-I', CHAIN, 'post-tool'], { input: JSON.stringify({ session_id: pre, tool_input: { subagent_type: 'osborn:writer' } }), encoding: 'utf-8', env: { PATH: process.env.PATH } })
  const c = JSON.parse(r.stdout).hookSpecificOutput.additionalContext
  assert.ok(/tester/.test(c) && /steward/.test(c) && /reviewer/.test(c), 'osborn:writer owes tester, steward, reviewer')
  assert.match(c, /`osborn:steward`/, 'the chain prompt names the plugin agent')
  const stop = spawnSync('python3', ['-I', CHAIN, 'stop'], { input: JSON.stringify({ session_id: pre }), encoding: 'utf-8', env: { PATH: process.env.PATH || '' } })
  assert.match(stop.stderr, /osborn:tester/, 'the stop gate names plugin agents')
}
for (let i = 1; i <= 3; i++) {
  const s = run('stop', {})
  assert.equal(s.code, 2, `block ${i}`)
  assert.match(s.err, /osborn:steward, osborn:reviewer/)
}
assert.equal(run('stop', {}).code, 0, 'at most 3 blocks')

run('post-tool', { tool_input: { subagent_type: 'steward' } })
run('post-tool', { tool_input: { subagent_type: 'pre-pr-reviewer' } })
assert.equal(run('stop', {}).code, 0, 'gate clears once steward and reviewer finished')

// A background launch owes and clears nothing; the counter resets after a chain completes.
run('post-tool', { tool_input: { subagent_type: 'writer', run_in_background: true } })
assert.equal(run('stop', {}).code, 0, 'background launch is skipped')
run('post-tool', { tool_input: { subagent_type: 'writer' } })
assert.equal(run('stop', {}).code, 2, 'a later chain is gated again')

// next: frontmatter is the same chain as ROLES (one source).
const PROMPTS = join(dirname(CHAIN), '..', '..', 'src', 'prompts')
for (const role of ROLE_NAMES) {
  if (!ROLES[role].chain) continue
  const m = readFileSync(join(PROMPTS, `chain-after-${role}.md`), 'utf-8').match(/^---\nnext:\s*(.*)\n---/)
  const next = m![1].split(',').map(s => s.trim())
  assert.deepEqual(next, ROLES[role].chain!.slice(0, next.length), `${role}: next: is a prefix of the ROLES chain`)
}
rmSync(join(tmpdir(), `osborn-chain-${process.getuid!()}`, `${session}.json`), { force: true })
console.log('plugin-chain ok')

// tester finishing before the writer (parallel launch) is not owed again
{
  const s2 = `p${Date.now()}`
  const r = (event: string, input: object, env: Record<string, string> = {}) =>
    spawnSync('python3', ['-I', CHAIN, event], { input: JSON.stringify({ session_id: s2, ...input }), encoding: 'utf-8', env: { PATH: process.env.PATH, ...env } })
  r('post-tool', { tool_input: { subagent_type: 'tester' } })
  r('post-tool', { tool_input: { subagent_type: 'writer' } })
  const st = r('stop', {})
  assert.equal(st.status, 2)
  assert.doesNotMatch(st.stderr, /tester/, 'tester already ran')
}

// OSBORN_CHAIN_DELEGATED removes steps CI runs
{
  const s3 = `d${Date.now()}`
  const env = { OSBORN_CHAIN_DELEGATED: 'steward,reviewer' }
  const r = (event: string, input: object) =>
    spawnSync('python3', ['-I', CHAIN, event], { input: JSON.stringify({ session_id: s3, ...input }), encoding: 'utf-8', env: { PATH: process.env.PATH, ...env } })
  assert.match(r('session-start', {}).stdout, /Delegated to CI here, do not run: reviewer, steward/)
  r('post-tool', { tool_input: { subagent_type: 'writer' } })
  r('post-tool', { tool_input: { subagent_type: 'tester' } })
  assert.equal(r('stop', {}).status, 0, 'nothing owed once steward and reviewer are delegated')
}
