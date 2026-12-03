// Plugin chain hooks: a writer finish owes tester, steward and reviewer; the Stop hook blocks at most 3 times;
// OSBORN_RUNTIME=1 is silent. Run with `npx tsx agent/tests/plugin-chain.test.ts`.
import assert from 'node:assert'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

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
assert.match(w.out, /tester/)
assert.match(w.out, /steward/)
assert.doesNotMatch(w.out, /^---/, 'frontmatter is not printed')

run('post-tool', { tool_input: { subagent_type: 'tester' } })
for (let i = 1; i <= 3; i++) {
  const s = run('stop', {})
  assert.equal(s.code, 2, `block ${i}`)
  assert.match(s.err, /steward, reviewer/)
}
assert.equal(run('stop', {}).code, 0, 'at most 3 blocks')

run('post-tool', { tool_input: { subagent_type: 'steward' } })
run('post-tool', { tool_input: { subagent_type: 'reviewer' } })
console.log('plugin-chain ok')
