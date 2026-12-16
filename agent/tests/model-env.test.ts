// The model subprocess must not hold the machine's sync token (#653): with it, the hub's pre-approved Bash could
// call /api/project-repo (or any other owner route) itself and skip the spoken-yes gates the agent holds.
// Run: npx tsx agent/tests/model-env.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { modelEnv } from '../src/claude-llm.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const t = (name: string, fn: () => void) => { fn(); console.log('ok -', name) }

t('modelEnv withholds the sync token and keeps everything else', () => {
  const env = { OSBORN_SYNC_TOKEN: 'tok-secret', ANTHROPIC_API_KEY: 'k', PATH: '/usr/bin', HOME: '/h' }
  const out = modelEnv(env)
  assert.equal(out.OSBORN_SYNC_TOKEN, undefined)
  assert.ok(!('OSBORN_SYNC_TOKEN' in out), 'absent, not an empty string: an empty one still reads as set to some callers')
  assert.deepEqual({ ...out }, { ANTHROPIC_API_KEY: 'k', PATH: '/usr/bin', HOME: '/h' })
  assert.equal(env.OSBORN_SYNC_TOKEN, 'tok-secret', 'the parent env is not mutated')
})

t('the SDK subprocess is built from modelEnv, not process.env', () => {
  // The guard is worth nothing if a later edit spreads process.env back in.
  const src = readFileSync(join(ROOT, 'agent', 'src', 'claude-llm.ts'), 'utf8')
  const line = src.split('\n').find((l) => l.includes('env: {') && l.includes('OSBORN_RUNTIME'))
  assert.ok(line, 'the SDK options still set env with OSBORN_RUNTIME')
  assert.match(line!, /modelEnv\(process\.env\)/)
  assert.doesNotMatch(line!, /\.\.\.process\.env/)
})

t('every reader of the token is in this process, not in what the model runs', () => {
  // If a skill or plugin ever needs it, this fails and the trade-off gets looked at again.
  // grep exits 1 when it matches nothing, which is the passing case here.
  const r = spawnSync('grep', ['-rl', 'OSBORN_SYNC_TOKEN', 'agent/plugin', '.claude/hooks'], { cwd: ROOT, encoding: 'utf8' })
  assert.ok(r.status === 0 || r.status === 1, `grep failed: ${r.stderr}`)
  const hits = String(r.stdout).split('\n').filter(Boolean)
  assert.deepEqual(hits, [], `these run inside the model subprocess and read the withheld token: ${hits.join(', ')}`)
})
