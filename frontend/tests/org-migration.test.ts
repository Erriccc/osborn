// Run: cd frontend && npx --yes tsx tests/org-migration.test.ts
// Spec (#863): cutover re-applies the right name to a cleared row and refuses to
// run without a row backup (or a live new deploy); the delete step waits out a window.
import assert from 'node:assert/strict'
import {
  CutoverRefusal, commitCutover, makeBackup, planCutover, restoreBackup,
  type CutoverStore, type InstanceRow, type PoolRow,
} from '../src/lib/org-migration'
import { deleteOldGate } from '../src/lib/org-migration-steps'

const SECRET = 'test-secret'
const poolRows = (): PoolRow[] => [{ id: 1, app_name: 'osborn-pool-abc' }]

const rows = (): InstanceRow[] => [
  { user_id: 'u1', sandbox_id: 'osborn-u1-n', server_url: 'https://osborn-u1-n.fly.dev', sandbox_url: 'https://osborn-u1-n.fly.dev', instance_type: 'cloud' },
  { user_id: 'u2', sandbox_id: 'osborn-pool-abc', server_url: 'https://osborn-pool-abc.fly.dev', sandbox_url: null, instance_type: 'cloud' },
  { user_id: 'u3', sandbox_id: null, server_url: 'http://localhost:8741', sandbox_url: null, instance_type: 'local' },
]
function fakeStore(initial: InstanceRow[], wipeOnce?: string) {
  const db = new Map(initial.map((r) => [r.user_id, { ...r }]))
  let wiped = false
  const writes: string[] = []
  const pool = new Map(poolRows().map((p) => [p.id, p.app_name]))
  const store: CutoverStore = {
    async listInstances() {
      const out = [...db.values()].map((r) => ({ ...r }))
      // A stale GET /api/sandbox clears one row right after the first write round.
      if (wipeOnce && writes.length && !wiped) { wiped = true; db.set(wipeOnce, { ...db.get(wipeOnce)!, sandbox_id: null, server_url: 'http://localhost:8741', sandbox_url: null }) }
      return out
    },
    async updateInstance(id, p) { writes.push(id); db.set(id, { ...db.get(id)!, ...p }) },
    async listPool() { return [...pool].map(([id, app_name]) => ({ id, app_name })) },
    async updatePool(id, app) { writes.push(`pool:${id}`); pool.set(id as number, app) },
  }
  return { store, db, writes, pool }
}
const sleep = async () => {}
const live = async () => true

;(async () => {
  const backup = makeBackup(rows(), poolRows(), SECRET)
  const nm = { 'osborn-pool-abc': 'osborn-pool-0123456789ab' }

  // refuses without a backup
  const a = fakeStore(rows())
  await assert.rejects(commitCutover({ backup: null, secret: SECRET, namemap: nm, store: a.store, deployLive: live, sleep }), (e: any) => e instanceof CutoverRefusal && e.code === 'no-backup')
  await assert.rejects(commitCutover({ backup: { ...backup, rows: [] }, secret: SECRET, namemap: nm, store: a.store, deployLive: live, sleep }), (e: any) => e.code === 'no-backup')
  await assert.rejects(commitCutover({ backup: { ...backup, hash: 'bad' }, secret: SECRET, namemap: nm, store: a.store, deployLive: live, sleep }), (e: any) => e.code === 'no-backup')
  assert.equal(a.writes.length, 0, 'nothing written without a backup')

  // refuses while the new deploy is not live
  await assert.rejects(commitCutover({ backup, secret: SECRET, namemap: nm, store: a.store, deployLive: async () => false, sleep }), (e: any) => e.code === 'not-live')
  assert.equal(a.writes.length, 0)
  // deployLive is handed the planned items, so the route can check the token against the first planned machine
  let seen: string[] = []
  await assert.rejects(commitCutover({ backup, secret: SECRET, namemap: nm, store: a.store, deployLive: async (items) => { seen = items.map((x) => x.to); return false }, sleep }), (e: any) => e.code === 'not-live')
  assert.ok(seen.length > 0 && a.writes.length === 0)

  // refuses a backup that lacks a live pool row
  const noPool = makeBackup(rows(), poolRows().slice(1), SECRET)
  await assert.rejects(commitCutover({ backup: noPool, secret: SECRET, namemap: nm, store: a.store, deployLive: live, sleep }), (e: any) => e.code === 'backup-mismatch')

  // refuses a backup that lacks a live row
  const stale = makeBackup(rows().slice(1), poolRows(), SECRET)
  await assert.rejects(commitCutover({ backup: stale, secret: SECRET, namemap: nm, store: a.store, deployLive: live, sleep }), (e: any) => e.code === 'backup-mismatch')

  // refuses a backup whose machine for a live row has since changed
  const moved = rows().map((r) => (r.user_id === 'u1' ? { ...r, sandbox_id: 'other-app' } : r))
  await assert.rejects(commitCutover({ backup: makeBackup(moved, poolRows(), SECRET), secret: SECRET, namemap: nm, store: a.store, deployLive: live, sleep }), (e: any) => e.code === 'backup-mismatch')

  // re-applies the right name to a row cleared mid-cutover
  const b = fakeStore(rows(), 'u1')
  const res = await commitCutover({ backup, secret: SECRET, namemap: nm, store: b.store, deployLive: live, sleep })
  assert.equal(b.db.get('u1')!.sandbox_id, 'osborn-u1-k')
  assert.equal(b.db.get('u1')!.server_url, 'https://osborn-u1-k.fly.dev')
  assert.equal(b.db.get('u2')!.sandbox_id, 'osborn-pool-0123456789ab')
  assert.equal(b.db.get('u3')!.sandbox_id, null, 'a user with no machine is untouched')
  assert.ok(res.repaired.includes('u1'), 'cleared row reported as repaired')

  // a pool app with no namemap entry is skipped, not guessed
  assert.deepEqual(planCutover(backup, {}).skipped.map((s) => s.userId), ['u2', 'pool:1'])

  // restore puts the backup back
  await restoreBackup(backup, SECRET, b.store)
  assert.equal(b.db.get('u1')!.sandbox_id, 'osborn-u1-n')

  // the machine_pool pointer moves with the instances, and a forged backup is refused
  assert.equal(b.pool.get(1), 'osborn-pool-abc', 'restore put the pool row back')
  const c = fakeStore(rows())
  await commitCutover({ backup, secret: SECRET, namemap: nm, store: c.store, deployLive: live, sleep })
  assert.equal(c.pool.get(1), 'osborn-pool-0123456789ab')
  await assert.rejects(commitCutover({ backup, secret: 'other', namemap: nm, store: c.store, deployLive: live, sleep }), (e: any) => e.code === 'no-backup')

  // delete window
  const t0 = '2026-12-01T00:00:00Z'
  assert.equal(deleteOldGate(null).open, false)
  assert.equal(deleteOldGate(t0, Date.parse(t0) + 6 * 864e5).open, false)
  assert.equal(deleteOldGate(t0, Date.parse(t0) + 7 * 864e5).open, true)
  console.log('org-migration: all passed')
})().catch((e) => { console.error(e); process.exit(1) })
