// Run: cd frontend && npx --yes tsx tests/org-migration.test.ts
// Spec (#863): cutover re-applies the right name to a cleared row and refuses to
// run without a row backup (or a live new deploy); the delete step waits out a window.
import assert from 'node:assert/strict'
import {
  CutoverRefusal, commitCutover, makeBackup, planCutover, restoreBackup,
  type CutoverStore, type InstanceRow, type PoolRow,
} from '../src/lib/org-migration'

const rows = (): InstanceRow[] => [
  { user_id: 'u1', sandbox_id: 'osborn-u1-n', server_url: 'https://osborn-u1-n.fly.dev', sandbox_url: 'https://osborn-u1-n.fly.dev', instance_type: 'cloud' },
  { user_id: 'u2', sandbox_id: 'osborn-pool-abc', server_url: 'https://osborn-pool-abc.fly.dev', sandbox_url: null, instance_type: 'cloud' },
  { user_id: 'u3', sandbox_id: null, server_url: 'http://localhost:8741', sandbox_url: null, instance_type: 'local' },
]
const SECRET = 'test-secret'
const poolRows = (): PoolRow[] => [{ id: 'p1', app_name: 'osborn-pool-abc' }]
function fakeStore(initial: InstanceRow[], wipeOnce?: string) {
  const pool = new Map(poolRows().map((p) => [p.id, { ...p }]))
  const db = new Map(initial.map((r) => [r.user_id, { ...r }]))
  let wiped = false
  const writes: string[] = []
  const store: CutoverStore = {
    async listInstances() {
      const out = [...db.values()].map((r) => ({ ...r }))
      // A stale GET /api/sandbox clears one row right after the first write round.
      if (wipeOnce && writes.length && !wiped) { wiped = true; db.set(wipeOnce, { ...db.get(wipeOnce)!, sandbox_id: null, server_url: 'http://localhost:8741', sandbox_url: null }) }
      return out
    },
    async updateInstance(id, p) { writes.push(id); db.set(id, { ...db.get(id)!, ...p }) },
    async listPool() { return [...pool.values()].map((p) => ({ ...p })) },
    async updatePool(id, app) { pool.set(id, { id, app_name: app }) },
  }
  return { store, db, writes, pool }
}
const sleep = async () => {}
const live = async (_probe: string) => true

;(async () => {
  const backup = makeBackup(rows(), poolRows(), SECRET)
  const nm = { 'osborn-pool-abc': 'osborn-pool-0123456789ab' }

  // refuses without a backup
  const a = fakeStore(rows())
  await assert.rejects(commitCutover({ backup: null, namemap: nm, store: a.store, secret: SECRET, deployLive: live, sleep }), (e: any) => e instanceof CutoverRefusal && e.code === 'no-backup')
  await assert.rejects(commitCutover({ backup: { ...backup, rows: [] }, namemap: nm, store: a.store, secret: SECRET, deployLive: live, sleep }), (e: any) => e.code === 'no-backup')
  await assert.rejects(commitCutover({ backup: { ...backup, hash: 'bad' }, namemap: nm, store: a.store, secret: SECRET, deployLive: live, sleep }), (e: any) => e.code === 'no-backup')
  assert.equal(a.writes.length, 0, 'nothing written without a backup')

  // refuses while the new deploy is not live
  await assert.rejects(commitCutover({ backup, namemap: nm, store: a.store, secret: SECRET, deployLive: async () => false, sleep }), (e: any) => e.code === 'not-live')
  assert.equal(a.writes.length, 0)

  // refuses a backup that lacks a live row
  const stale = makeBackup(rows().slice(1), poolRows(), SECRET)
  await assert.rejects(commitCutover({ backup: stale, namemap: nm, store: a.store, secret: SECRET, deployLive: live, sleep }), (e: any) => e.code === 'backup-mismatch')

  // re-applies the right name to a row cleared mid-cutover
  const b = fakeStore(rows(), 'u1')
  const res = await commitCutover({ backup, namemap: nm, store: b.store, secret: SECRET, deployLive: live, sleep })
  assert.equal(b.db.get('u1')!.sandbox_id, 'osborn-u1-k')
  assert.equal(b.db.get('u1')!.server_url, 'https://osborn-u1-k.fly.dev')
  assert.equal(b.db.get('u2')!.sandbox_id, 'osborn-pool-0123456789ab')
  assert.equal(b.db.get('u3')!.sandbox_id, null, 'a user with no machine is untouched')
  assert.ok(res.repaired.includes('u1'), 'cleared row reported as repaired')

  // a pool app with no namemap entry is skipped, not guessed
  assert.deepEqual(planCutover(backup, {}).skipped.map((s) => s.userId), ['u2', 'pool:p1'])

  // restore puts the backup back
  await restoreBackup(backup, b.store, SECRET)
  assert.equal(b.db.get('u1')!.sandbox_id, 'osborn-u1-n')

  assert.equal(b.pool.get('p1')!.app_name, 'osborn-pool-abc', 'restore puts the pool row back too')

  // the pool row moves with the instances rows
  const c = fakeStore(rows())
  await commitCutover({ backup, namemap: nm, store: c.store, secret: SECRET, deployLive: live, sleep })
  assert.equal(c.pool.get('p1')!.app_name, 'osborn-pool-0123456789ab')

  // a backup forged without the server secret is refused
  const forged = makeBackup(rows(), poolRows(), 'other')
  await assert.rejects(commitCutover({ backup: forged, namemap: nm, store: a.store, secret: SECRET, deployLive: live, sleep }), (e: any) => e.code === 'no-backup')
  await assert.rejects(restoreBackup(forged, a.store, SECRET), (e: any) => e.code === 'no-backup')

  // the probe is a planned destination app, and two users on one destination are refused
  let probed = ''
  await commitCutover({ backup, namemap: nm, store: fakeStore(rows()).store, secret: SECRET, deployLive: async (p) => { probed = p; return true }, sleep })
  assert.equal(probed, 'osborn-u1-k')
  const dup = makeBackup([...rows(), { user_id: 'u4', sandbox_id: 'osborn-u1-k', server_url: null, sandbox_url: null, instance_type: 'cloud' }], poolRows(), SECRET)
  await assert.rejects(commitCutover({ backup: dup, namemap: nm, store: fakeStore(rows()).store, secret: SECRET, deployLive: live, sleep }), (e: any) => e.code === 'collision')
  console.log('org-migration: all passed')
})().catch((e) => { console.error(e); process.exit(1) })
