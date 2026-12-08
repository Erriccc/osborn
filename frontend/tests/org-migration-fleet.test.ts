// Run: cd frontend && npx --yes tsx tests/org-migration-fleet.test.ts
// Fly cross-org migration steps (#862) against a faked Fly API: call order, stripped env,
// dormant machines skipped, Claude login files copied.
import assert from 'node:assert'
import {
  CREDENTIAL_FILES, enumerateFleet, isAppName, newPoolAppName, pullData, pullFinish, replicateApp, type MigrationDeps,
} from '../src/lib/org-migration-fleet'
import { resolveDstApp } from '../src/lib/org-migration'

const SRC = 'src-token-SECRET'
const DST = 'dst-token-SECRET'
const calls: string[] = []
const bodies: any[] = []
const execs: { app: string; cmd: string }[] = []
const pings: string[] = []

const srcMachine = (env: Record<string, string>) => ({
  id: 'm1', region: 'iad', state: 'started',
  config: { image: 'registry.fly.io/osborn-sandbox3:0.9', env, mounts: [{ name: 'workspace', path: '/workspace', volume: 'vol_src' }] },
})
const sources: Record<string, any[]> = {
  'osborn-alice-n': [srcMachine({ HOME: '/root', OSBORN_CWD: '/x', DEV_APP_NAME: 'a', DEV_DOMAIN: 'd', FLY_API_TOKEN: SRC, OSBORN_SYNC_TOKEN: 'sync123', KEEP: 'yes' })],
  'osborn-dormant-n': [srcMachine({ FLY_API_TOKEN: SRC })],
  'osborn-pool-abc123': [srcMachine({ FLY_API_TOKEN: SRC })],
}
const dests: Record<string, any[]> = { 'osborn-alice-k': [{ id: 'd1', state: 'started', config: {} }] }
let extracted = false

const deps: MigrationDeps = {
  pollTries: 3,
  sleep: async () => {},
  ping: async (u) => { pings.push(u) },
  fly: async (method, path, token, body) => {
    calls.push(`${method} ${path}`)
    if (body !== undefined) bodies.push({ path, token, body })
    if (method === 'GET' && path.startsWith('/apps?org_slug=')) {
      return { status: 200, data: { apps: [{ name: 'osborn-alice-n' }, { name: 'osborn-pool-abc123' }, { name: 'osborn-sandbox3' }, { name: 'other' }] } }
    }
    let m
    if ((m = path.match(/^\/apps\/([^/]+)\/machines$/)) && method === 'GET') {
      return { status: 200, data: (token === SRC ? sources : dests)[m[1]] ?? [] }
    }
    if (method === 'GET' && /\/machines\/\w+$/.test(path)) return { status: 200, data: { state: 'started' } }
    if (method === 'GET' && /\/volumes$/.test(path)) return { status: 200, data: [{ id: 'vol_src', size_gb: 40 }] }
    if (method === 'POST' && /\/volumes$/.test(path)) return { status: 200, data: { id: 'vol_new' } }
    if (method === 'POST' && /\/machines$/.test(path)) return { status: 200, data: { id: 'newm' } }
    if ((m = path.match(/^\/apps\/([^/]+)\/machines\/\w+\/exec$/))) {
      const cmd: string = (body as any).command[2]
      execs.push({ app: m[1], cmd })
      if (cmd.startsWith('printenv')) return { status: 200, data: { stdout: '' } } // dormant: no token anywhere
      if (cmd.includes('.jsonl')) return { status: 200, data: { stdout: '7\n' } }
      if (cmd.startsWith('cat /tmp/m2m.done')) return { status: 200, data: { stdout: extracted ? 'OK\n' : '' } }
      if (cmd.includes('nohup')) { extracted = true; return { status: 200, data: { stdout: 'LAUNCHED' } } }
      if (cmd.startsWith('base64')) return { status: 200, data: { stdout: cmd.includes('.credentials.json') ? 'eyJ0b2tlbiI6MX0=' : '' } }
      return { status: 200, data: { stdout: '' } }
    }
    return { status: 200, data: {} }
  },
}

async function main() {
  // names
  assert.equal(resolveDstApp('osborn-alice-n', {}), 'osborn-alice-k')
  assert.equal(resolveDstApp('osborn-alice-k', {}), 'osborn-alice-k', 'idempotent')
  assert.match(newPoolAppName('osborn-pool-abc123'), /^osborn-pool-[0-9a-f]{12}$/)
  assert.equal(newPoolAppName('osborn-pool-abc123'), newPoolAppName('osborn-pool-abc123'), 'same source, same name: a rerun finds its app')

  // enumerate: sprites and pools, not the image app or foreign apps
  const fleet = await enumerateFleet(deps, 'myorg', SRC)
  assert.deepEqual(fleet.map((f) => [f.app, f.kind]), [['osborn-alice-n', 'sprite'], ['osborn-pool-abc123', 'pool']])

  // replicate: steps in order
  calls.length = 0; bodies.length = 0
  const keep = dests['osborn-alice-k']; delete dests['osborn-alice-k']
  const rep = await replicateApp(deps, { src: SRC, dst: DST }, 'osborn-alice-n')
  assert.equal(rep.dst, 'osborn-alice-k')
  const order = ['POST /apps', 'POST /apps/osborn-alice-k/ip_assignments', 'GET /apps/osborn-alice-n/volumes', 'POST /apps/osborn-alice-k/volumes', 'POST /apps/osborn-alice-k/machines']
  let at = -1
  for (const step of order) {
    const i = calls.indexOf(step, at + 1)
    assert.ok(i > at, `step "${step}" out of order or missing in ${JSON.stringify(calls)}`)
    at = i
  }
  const vol = bodies.find((b) => b.path === '/apps/osborn-alice-k/volumes')
  assert.equal(vol.body.size_gb, 40, 'volume sized to source')
  const mach = bodies.find((b) => b.path === '/apps/osborn-alice-k/machines')
  assert.equal(mach.token, DST)
  assert.equal(mach.body.config.image, 'registry.fly.io/osborn-sandbox4:latest')
  assert.equal(mach.body.config.mounts[0].volume, 'vol_new')
  const env = mach.body.config.env
  assert.deepEqual(Object.keys(env).sort(), ['FLY_API_TOKEN', 'KEEP', 'OSBORN_SYNC_TOKEN'])
  assert.equal(env.FLY_API_TOKEN, DST, 'FLY_API_TOKEN swapped')
  assert.ok(!JSON.stringify(bodies).includes(SRC), 'source token never reaches the dest org')

  // a rerun on a dest that already has a machine creates no second volume or machine
  dests['osborn-alice-k'] = keep
  calls.length = 0
  const again = await replicateApp(deps, { src: SRC, dst: DST }, 'osborn-alice-n')
  assert.equal(again.machines.length, 1)
  assert.ok(!calls.some((c) => c.startsWith('POST') && /\/(volumes|machines)$/.test(c)), 'no duplicate volume or machine')

  // a failed Fly call stops the step instead of carrying on
  const failing: MigrationDeps = { ...deps, fly: async (m, p, t, b) => (p === '/apps' && m === 'POST' ? { status: 401, data: {} } : deps.fly(m, p, t, b)) }
  await assert.rejects(replicateApp(failing, { src: SRC, dst: DST }, 'osborn-alice-n'), /create app osborn-alice-k failed \(HTTP 401\)/)
  const down: MigrationDeps = { ...deps, fly: async () => ({ status: 503, data: 'x' }) }
  await assert.rejects(enumerateFleet(down, 'myorg', SRC), /HTTP 503/)

  // pool app gets a fresh osborn-pool-<hex> name
  const pool = await replicateApp(deps, { src: SRC, dst: DST }, 'osborn-pool-abc123')
  assert.match(pool.dst, /^osborn-pool-[0-9a-f]{12}$/)
  assert.notEqual(pool.dst, 'osborn-pool-abc123')
  assert.equal((await replicateApp(deps, { src: SRC, dst: DST }, 'osborn-pool-abc123')).dst, pool.dst, 'rerun targets the same pool app')

  // infrastructure apps and a sprite's wrong destination are refused
  await assert.rejects(replicateApp(deps, { src: SRC, dst: DST }, 'osborn-sandbox3'), /bad app name/)
  await assert.rejects(replicateApp(deps, { src: SRC, dst: DST }, 'osborn-alice-n', undefined, 'osborn-pool-ffffff'), /bad dest app name/)

  // a rerun after a failed machine create reuses the unattached volume
  delete dests['osborn-alice-k']
  const spareVols: MigrationDeps = { ...deps, fly: async (m, p, t, b) => (m === 'GET' && p === '/apps/osborn-alice-k/volumes' ? { status: 200, data: [{ id: 'vol_spare', name: 'workspace', region: 'iad' }] } : deps.fly(m, p, t, b)) }
  calls.length = 0; bodies.length = 0
  const reused = await replicateApp(spareVols, { src: SRC, dst: DST }, 'osborn-alice-n')
  assert.equal(reused.machines[0].volume, 'vol_spare')
  assert.ok(!bodies.some((b) => b.path === '/apps/osborn-alice-k/volumes'), 'no second volume')
  dests['osborn-alice-k'] = keep

  // pull: dormant skipped
  execs.length = 0
  const dormant = await pullData(deps, { src: SRC, dst: DST }, 'osborn-dormant-n', 'osborn-dormant-k')
  assert.equal(dormant.status, 'skipped')
  assert.ok(!execs.some((e) => e.app === 'osborn-dormant-k'), 'nothing run on the dest of a dormant machine')

  // pull: download to a file, then extract, then credentials, then parity
  execs.length = 0; pings.length = 0
  const res = await pullData(deps, { src: SRC, dst: DST }, 'osborn-alice-n', 'osborn-alice-k')
  assert.equal(res.status, 'ok')
  assert.ok(pings[0].startsWith('https://osborn-alice-n.fly.dev'), 'source woken by request')
  const pull = execs.find((e) => e.cmd.includes('nohup'))!
  assert.equal(pull.app, 'osborn-alice-k', 'the dest runs the transfer')
  assert.ok(pull.cmd.indexOf('-o /workspace/_exp.tgz') < pull.cmd.indexOf('tar xzf'), 'download to a file first, extract after')
  assert.ok(!pull.cmd.includes('| tar'))
  assert.ok(!execs.some((e) => e.app === 'osborn-alice-k' && e.cmd.includes('sync123') && e.cmd.includes('nohup')), 'token is read from a file, not inlined in the pull')
  assert.deepEqual(res.credentialsCopied, ['.credentials.json'])
  const write = execs.find((e) => e.app === 'osborn-alice-k' && e.cmd.includes('base64 -d'))!
  assert.ok(write.cmd.includes(CREDENTIAL_FILES[0]) && write.cmd.includes('chmod 600'))
  assert.deepEqual(res.parity, { src: 7, dst: 7, equal: true })

  // a failed credential write is not reported as copied
  extracted = true
  const noWrite: MigrationDeps = { ...deps, fly: async (m, p, t, b) => (p.endsWith('/exec') && (b as any).command[2].includes('base64 -d') ? { status: 200, data: { stdout: '', exit_code: 1 } } : deps.fly(m, p, t, b)) }
  const failedCopy = await pullFinish(noWrite, { src: SRC, dst: DST }, 'osborn-alice-n', 'osborn-alice-k')
  assert.deepEqual(failedCopy.credentialsCopied, [])

  assert.ok(isAppName('osborn-alice-n') && !isAppName('other-app') && !isAppName('osborn-x; rm'), 'only osborn fleet apps')
  await assert.rejects(pullData(deps, { src: SRC, dst: DST }, 'other-app', 'osborn-alice-k'), /bad app name/)

  console.log('org-migration: enumerate, replicate (order, env, volume, pool name), dormant skip, m2m pull, credentials, parity OK')
}
main().catch((e) => { console.error(e); process.exit(1) })
