// Run: cd frontend && npx --yes tsx tests/org-migration-runner.test.ts
// The unattended org-migration runner (#864) against a faked Fly API and row store: a full run
// completes, stops at each gate until approved, flips rows only after both, leaks no token.
import assert from 'node:assert'
import { runMigration, type GatedStep, type RunnerNotice } from '../src/lib/org-migration-runner'
import { newPoolAppName, type MigrationDeps } from '../src/lib/org-migration-fleet'
import type { CutoverStore, InstanceRow, PoolRow } from '../src/lib/org-migration'

const SRC = 'src-token-SECRET'
const DST = 'dst-token-SECRET'
const KEY = 'service-role-SECRET'

function world(opts: { parityBreak?: boolean; failCreate?: boolean; tokenExecFail?: boolean; pullFailFor?: string } = {}) {
  const calls: string[] = []
  const created = new Set<string>()
  const done = new Set<string>()
  const meta: Record<string, Record<string, string>> = {}
  const src: Record<string, any[]> = {
    'osborn-alice-n': [{ id: 'm1', region: 'iad', config: { image: 'registry.fly.io/osborn-sandbox3:1', env: { FLY_API_TOKEN: SRC, OSBORN_SYNC_TOKEN: 'sync1' }, mounts: [{ name: 'workspace', path: '/workspace', volume: 'v1' }] } }],
    'osborn-pool-abc123': [{ id: 'm2', region: 'iad', config: { image: 'registry.fly.io/osborn-sandbox3:1', env: { FLY_API_TOKEN: SRC, OSBORN_SYNC_TOKEN: 'sync2' }, mounts: [{ name: 'workspace', path: '/workspace', volume: 'v2' }] } }],
  }
  if (opts.tokenExecFail) for (const ms of Object.values(src)) delete ms[0].config.env.OSBORN_SYNC_TOKEN
  const deps: MigrationDeps = {
    pollTries: 3,
    sleep: async () => {},
    ping: async () => {},
    fly: async (method, path, token, body) => {
      calls.push(`${method} ${path}`)
      if (method === 'GET' && path.startsWith('/apps?org_slug=')) return { status: 200, data: { apps: [{ name: 'osborn-alice-n' }, { name: 'osborn-pool-abc123' }, { name: 'osborn-sandbox4' }] } }
      let m
      if (method === 'POST' && path === '/apps') {
        if (opts.failCreate) return { status: 500, data: `boom ${token}` }
        created.add((body as any).app_name); return { status: 200, data: {} }
      }
      if (method === 'POST' && path.endsWith('/ip_assignments')) return { status: 200, data: {} }
      if ((m = path.match(/^\/apps\/([^/]+)\/machines$/)) && method === 'GET') {
        if (token === SRC) return { status: 200, data: src[m[1]] ?? [] }
        if (!created.has(m[1])) return { status: 404, data: 'app not found' }
        return { status: 200, data: done.has('machine:' + m[1]) ? [{ id: 'd1', config: { metadata: { ...meta[m[1]] } } }] : [] }
      }
      if (method === 'POST' && (m = path.match(/^\/apps\/([^/]+)\/machines$/))) { done.add('machine:' + m[1]); return { status: 200, data: { id: 'd1' } } }
      if ((m = path.match(/^\/apps\/([^/]+)\/machines\/\w+\/metadata\/(\w+)$/))) {
        if (method === 'POST') (meta[m[1]] ??= {})[m[2]] = (body as any).value
        else if (meta[m[1]]?.[m[2]] === undefined) return { status: 404, data: {} }
        else delete meta[m[1]][m[2]]
        return { status: 200, data: {} }
      }
      if (method === 'GET' && /\/volumes$/.test(path)) return { status: 200, data: [{ id: 'v1', size_gb: 10 }, { id: 'v2', size_gb: 10 }] }
      if (method === 'POST' && /\/volumes$/.test(path)) return { status: 200, data: { id: 'vnew' } }
      if (method === 'GET' && /\/machines\/\w+$/.test(path)) return { status: 200, data: { state: 'started' } }
      if (/\/exec$/.test(path)) {
        const cmd: string = (body as any).command[2]
        if (opts.tokenExecFail && cmd.startsWith('printenv')) return { status: 500, data: 'exec failed' }
        if (cmd.includes('.jsonl')) return { status: 200, data: { stdout: opts.parityBreak && token === DST ? '3' : '5' } }
        if (cmd.startsWith('cat /tmp/m2m.done')) return { status: 200, data: { stdout: opts.pullFailFor && path.startsWith(`/apps/${opts.pullFailFor}/`) ? 'FAIL' : 'OK' } }
        return { status: 200, data: { stdout: '' } }
      }
      return { status: 200, data: {} }
    },
  }
  return { deps, calls }
}

function store() {
  const rows: InstanceRow[] = [{ user_id: 'u1', sandbox_id: 'osborn-alice-n', server_url: 'https://osborn-alice-n.fly.dev', sandbox_url: 'https://osborn-alice-n.fly.dev', status: 'running' }]
  const pool: PoolRow[] = [{ id: 1, app_name: 'osborn-pool-abc123' }]
  const s: CutoverStore = {
    listInstances: async () => rows.map((r) => ({ ...r })),
    updateInstance: async (id, patch) => { Object.assign(rows.find((r) => r.user_id === id)!, patch) },
    listPool: async () => pool.map((p) => ({ ...p })),
    updatePool: async (id, name) => { pool.find((p) => p.id === id)!.app_name = name },
  }
  return { s, rows, pool }
}

async function run(approve: GatedStep[], w = world(), st = store(), live = true) {
  const notices: RunnerNotice[] = []
  const result = await runMigration({
    deps: w.deps, tokens: { src: SRC, dst: DST }, srcOrg: 'old',
    approved: new Set(approve),
    notify: async (n) => { notices.push(n) },
    cutover: { store: st.s, secret: KEY, deployLive: async () => live, sleep: async () => {} },
    now: () => new Date('2026-12-08T00:00:00Z'),
  })
  return { result, notices, w, st }
}

/** The cutover dispatch, after the confirm dispatch replicated and pulled into the same world. */
async function cut(w = world(), st = store(), live = true) {
  await run(['confirm'], w, st)
  w.calls.length = 0
  return run(['confirm', 'cutover'], w, st, live)
}

async function main() {
  // No approval: everything up to the confirm gate runs unattended, nothing is flipped.
  let r = await run([])
  assert.deepEqual(r.result, { status: 'paused', at: 'confirm' })
  assert.equal(r.notices.at(-1)!.kind, 'gate')
  assert.match(r.notices.at(-1)!.text, /approve=confirm/)
  assert.ok(r.w.calls.includes('POST /apps/osborn-alice-k/machines'), 'replicated')
  assert.equal(r.st.rows[0].sandbox_id, 'osborn-alice-n', 'no flip before approval')

  // Confirm only: stops at the cutover gate.
  r = await run(['confirm'])
  assert.deepEqual(r.result, { status: 'paused', at: 'cutover' })
  assert.equal(r.st.rows[0].sandbox_id, 'osborn-alice-n')

  // Both approved: completes, rows flipped, pool app renamed to the fresh name, delete step only reported.
  r = await cut()
  assert.equal(r.result.status, 'done')
  assert.equal(r.st.rows[0].sandbox_id, 'osborn-alice-k')
  assert.match(r.st.pool[0].app_name, /^osborn-pool-[0-9a-f]{12}$/)
  assert.notEqual(r.st.pool[0].app_name, 'osborn-pool-abc123')
  assert.deepEqual(r.result, { status: 'done', deleteOpensAt: '2026-12-15T00:00:00.000Z' })
  assert.equal(r.notices.at(-1)!.kind, 'done')
  assert.ok(!r.w.calls.some((c) => c.startsWith('DELETE')), 'the old org is never deleted')
  assert.ok(!r.w.calls.some((c) => c.startsWith('POST')), 'the cutover dispatch does not replicate or pull again')

  // A cutover dispatch with nothing replicated in the new org fails before any row is touched.
  r = await run(['confirm', 'cutover'])
  assert.equal(r.result.status, 'failed')
  assert.equal((r.result as any).at, 'check')
  assert.match((r.result as any).reason, /not replicated.*approve=confirm first/)
  assert.equal(r.st.rows[0].sandbox_id, 'osborn-alice-n')
  assert.ok(!r.w.calls.some((c) => c.startsWith('POST')), 'nothing replicated or pulled')

  // A confirm run whose pull fails for one of two apps verifies neither: the cutover dispatch fails at check, rows unchanged.
  // The run before it verified both, so this also proves a re-pull voids the earlier mark.
  const wpOpts: { pullFailFor?: string } = {}
  const wp = world(wpOpts); const stp = store()
  assert.deepEqual((await run(['confirm'], wp, stp)).result, { status: 'paused', at: 'cutover' })
  wpOpts.pullFailFor = 'osborn-alice-k'
  const rp1 = await run(['confirm'], wp, stp)
  assert.equal((rp1.result as any).at, 'pull')
  const rp2 = await run(['confirm', 'cutover'], wp, stp)
  assert.equal(rp2.result.status, 'failed')
  assert.equal((rp2.result as any).at, 'check')
  assert.match((rp2.result as any).reason, /pull not verified/)
  assert.equal(stp.rows[0].sandbox_id, 'osborn-alice-n')
  assert.equal(stp.pool[0].app_name, 'osborn-pool-abc123')

  // A verified mark older than the allowed age is stale: the cutover dispatch refuses at check, rows unchanged.
  const ws = world(); const sts = store()
  await run(['confirm'], ws, sts)
  const late = await runMigration({
    deps: ws.deps, tokens: { src: SRC, dst: DST }, srcOrg: 'old', approved: new Set<GatedStep>(['confirm', 'cutover']),
    notify: async () => {}, cutover: { store: sts.s, secret: KEY, deployLive: async () => true, sleep: async () => {} },
    now: () => new Date('2026-12-11T00:00:00Z'),
  })
  assert.equal((late as any).at, 'check')
  assert.match((late as any).reason, /verified over 48 h ago/)
  assert.equal(sts.rows[0].sandbox_id, 'osborn-alice-n')

  // An unapproved first dispatch marks nothing: `confirm,cutover` straight after it cannot flip.
  const wn = world(); const stn = store()
  await run([], wn, stn)
  const noMark = await run(['confirm', 'cutover'], wn, stn)
  assert.equal((noMark.result as any).at, 'check')
  assert.match((noMark.result as any).reason, /pull not verified/)
  assert.equal(stn.rows[0].sandbox_id, 'osborn-alice-n')

  // A namemap that renames a sprite app is refused like the stepper's route does, before anything is replicated.
  const wr = world(); const str = store()
  const renamed = await runMigration({
    deps: wr.deps, tokens: { src: SRC, dst: DST }, srcOrg: 'old', approved: new Set<GatedStep>(),
    notify: async () => {}, cutover: { store: str.s, secret: KEY, deployLive: async () => true, sleep: async () => {}, namemap: { 'osborn-alice-n': 'osborn-other-k' } },
    now: () => new Date('2026-12-08T00:00:00Z'),
  })
  assert.equal((renamed as any).at, 'enumerate')
  assert.match((renamed as any).reason, /renames a sprite app/)
  assert.ok(!wr.calls.some((c) => c.startsWith('POST')), 'nothing replicated')

  // Deploy not live: cutover refuses, the run fails and rows stay.
  r = await cut(world(), store(), false)
  assert.equal(r.result.status, 'failed')
  assert.equal((r.result as any).at, 'cutover')
  assert.equal(r.st.rows[0].sandbox_id, 'osborn-alice-n')

  // Parity mismatch stops before any gate.
  r = await run(['confirm'], world({ parityBreak: true }))
  assert.equal(r.result.status, 'failed')
  assert.equal((r.result as any).at, 'verify')
  assert.equal(r.st.rows[0].sandbox_id, 'osborn-alice-n')

  // A Fly failure is reported, and no notice or result carries a token.
  r = await run(['confirm'], world({ failCreate: true }))
  assert.equal(r.result.status, 'failed')
  assert.equal(r.notices.at(-1)!.kind, 'failed')
  const all = JSON.stringify([r.notices, r.result])
  for (const s of [SRC, DST, KEY]) assert.ok(!all.includes(s), 'secret leaked')

  // A pool app's namemap entry names the app replicate creates, and the flip uses it (a sprite app keeps the rule's name).
  const nm = world(); const st2 = store()
  const out: RunnerNotice[] = []
  const nmRun = (approve: GatedStep[]) => runMigration({
    deps: nm.deps, tokens: { src: SRC, dst: DST }, srcOrg: 'old', approved: new Set<GatedStep>(approve),
    notify: async (n) => { out.push(n) },
    cutover: { store: st2.s, secret: KEY, namemap: { 'osborn-pool-abc123': 'osborn-pool-def456abc789' }, deployLive: async () => true, sleep: async () => {} },
  })
  await nmRun(['confirm'])
  const r2 = await nmRun(['confirm', 'cutover'])
  assert.equal(r2.status, 'done')
  assert.ok(nm.calls.includes('POST /apps/osborn-pool-def456abc789/machines'), 'replicated under the mapped name')
  assert.equal(st2.pool[0].app_name, 'osborn-pool-def456abc789')
  assert.equal(st2.rows[0].sandbox_id, 'osborn-alice-k', 'the sprite app keeps the rule name (the cutover backup needs an instance row)')
  assert.ok(!JSON.stringify(out).includes('osborn-pool'), 'notices name no app')

  // A failed cutover restores the rows from the backup (the write fails once; the restore's own writes go through).
  const st3 = store()
  let broke = false
  const flaky: typeof st3.s = { ...st3.s, updateInstance: async (id, patch) => { await st3.s.updateInstance(id, patch); if (!broke) { broke = true; throw new Error('write broke') } } }
  const w3 = world()
  await run(['confirm'], w3, st3)
  const r3 = await run(['confirm', 'cutover'], w3, { ...st3, s: flaky })
  assert.equal(r3.result.status, 'failed')
  assert.equal(st3.rows[0].sandbox_id, 'osborn-alice-n', 'rolled back')
  assert.match(r3.notices.at(-1)!.text, /Restored \d+ row/)
  assert.doesNotMatch(r3.notices.at(-1)!.text, /Dispatch again to resume/, 'a cutover failure never says to just dispatch again')

  // A dispatch after the cutover (rows already name the new machines) stops before replicate and pull.
  const st4 = store()
  st4.rows[0].sandbox_id = 'osborn-alice-k'
  const w4 = world()
  const r4 = await run(['confirm', 'cutover'], w4, st4)
  assert.equal(r4.result.status, 'failed')
  assert.match((r4.result as any).reason, /already point at the new org/)
  assert.ok(!w4.calls.some((c) => c.startsWith('POST')), 'nothing replicated or pulled over the new machines')
  assert.equal(st4.rows[0].sandbox_id, 'osborn-alice-k')

  // A pool row already on its new app name also counts as a flipped cutover.
  const st5 = store()
  st5.pool[0].app_name = newPoolAppName('osborn-pool-abc123')
  const r5 = await run(['confirm', 'cutover'], world(), st5)
  assert.match((r5.result as any).reason, /already point at the new org/)

  // A machine whose token lookup failed is not dormant: the run fails instead of skipping its data.
  const r6 = await run(['confirm'], world({ tokenExecFail: true }))
  assert.equal(r6.result.status, 'failed')
  assert.equal((r6.result as any).at, 'pull')

  // A failure before any row is written (deploy check throws) restores nothing.
  const st7 = store()
  st7.rows[0].server_url = 'changed-after-backup'
  const w7 = world()
  await run(['confirm'], w7)
  const n7: RunnerNotice[] = []
  const r7 = await runMigration({
    deps: w7.deps, tokens: { src: SRC, dst: DST }, srcOrg: 'old', approved: new Set<GatedStep>(['confirm', 'cutover']),
    notify: async (n) => { n7.push(n) },
    cutover: { store: st7.s, secret: KEY, deployLive: async () => { throw new Error('network') }, sleep: async () => {} },
    // Same frozen clock as the run() above that wrote the mark: on the real clock
    // the mark reads as stale once the day moves past the 48 h window.
    now: () => new Date('2026-12-08T00:00:00Z'),
  })
  assert.equal(r7.status, 'failed')
  assert.equal(st7.rows[0].server_url, 'changed-after-backup', 'no restore when nothing was written')
  assert.match(n7.at(-1)!.text, /No row was changed/)

  console.log('org-migration-runner: unattended run, both gates, cutover flip, failures, no secret in notices OK')
}
main().catch((e) => { console.error(e); process.exit(1) })
