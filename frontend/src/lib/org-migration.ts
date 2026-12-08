import { createHmac } from 'node:crypto'
import { sameBytes } from './standard-webhook'

/**
 * org-migration.ts — the pure half of the admin "Migrate org" flow (#863, #507).
 *
 * Cutover is wipe-proof: while the serving token's org differs from the app
 * names in the DB, GET /api/sandbox 404s and clears instances.sandbox_id. So
 * the flip is keyed by user_id from a row backup, re-applies the right name to
 * a row that was already cleared, and re-checks until the rows stay put. It
 * refuses to run without a backup that covers every row it would touch, and
 * without proof the new deploy is live. The flip covers instances and machine_pool; resolveDstApp, rowDefaults and MigrateOrg.tsx parseNamemap mirror resolve(), the PATCH defaults and nm_load() in .claude/skills/org-migration/scripts/migrate.py. The backup hash is an HMAC under a server secret.
 */

export type InstanceRow = {
  user_id: string
  sandbox_id: string | null
  server_url: string | null
  sandbox_url: string | null
  instance_type?: string | null
  sandbox_status?: string | null
  status?: string | null
}

export type RowPatch = {
  sandbox_id: string
  server_url: string | null
  sandbox_url: string | null
  instance_type: string
  sandbox_status: string
  status: string
}

export type PoolRow = { id: string | number; app_name: string }

export interface CutoverStore {
  /** Every instances row, including ones a 404 already cleared. */
  listInstances(): Promise<InstanceRow[]>
  updateInstance(userId: string, patch: RowPatch): Promise<void>
  listPool(): Promise<PoolRow[]>
  updatePool(id: PoolRow['id'], appName: string): Promise<void>
}

export type Backup = { takenAt: string; rows: InstanceRow[]; pool: PoolRow[]; hash: string }

export class CutoverRefusal extends Error {
  constructor(public code: 'no-backup' | 'backup-mismatch' | 'not-live' | 'unstable' | 'nothing-to-flip', message: string) {
    super(message)
    this.name = 'CutoverRefusal'
  }
}

export const DST_SUFFIX = '-k'

export type NameMap = Record<string, string>

export function isPoolApp(name: string): boolean {
  return name.includes('-pool-')
}

/** src app -> dst app. The namemap wins (pool apps need fresh names); sprites use the idempotent transform. */
export function resolveDstApp(src: string, namemap: NameMap, suffix = DST_SUFFIX): string | null {
  if (namemap[src]) return namemap[src]
  if (isPoolApp(src)) return null
  if (src.endsWith(suffix)) return src
  return src.replace(/-n$/, '') + suffix
}

function hashBackup(rows: InstanceRow[], pool: PoolRow[], secret: string): string {
  return createHmac('sha256', secret).update(JSON.stringify({ rows, pool })).digest('hex')
}

export function makeBackup(rows: InstanceRow[], pool: PoolRow[], secret: string, now = new Date()): Backup {
  const kept = rows.map((r) => ({
    user_id: r.user_id,
    sandbox_id: r.sandbox_id ?? null,
    server_url: r.server_url ?? null,
    sandbox_url: r.sandbox_url ?? null,
    instance_type: r.instance_type ?? null,
    sandbox_status: r.sandbox_status ?? null,
    status: r.status ?? null,
  }))
  const kpool = pool.map((p) => ({ id: p.id, app_name: p.app_name }))
  return { takenAt: now.toISOString(), rows: kept, pool: kpool, hash: hashBackup(kept, kpool, secret) }
}

/** True only for a non-empty backup whose HMAC matches its rows (so the client cannot forge one). */
export function backupIsValid(b: Backup | null | undefined, secret: string): b is Backup {
  return !!b && Array.isArray(b.rows) && Array.isArray(b.pool) && b.rows.length > 0 && typeof b.hash === 'string' && sameBytes(Buffer.from(b.hash), Buffer.from(hashBackup(b.rows, b.pool, secret)))
}

export type CutoverPlanItem = { userId: string; from: string; to: string; patch: RowPatch }
export type PoolPlanItem = { id: PoolRow['id']; from: string; to: string }

function rowDefaults(r: InstanceRow, instanceType = r.instance_type || 'cloud') {
  return { instance_type: instanceType, sandbox_status: r.sandbox_status || 'stopped', status: r.status || 'stopped' }
}

/** What the flip would write, from the backup alone (never from live rows, which may be cleared). */
export function planCutover(backup: Backup, namemap: NameMap): { items: CutoverPlanItem[]; pool: PoolPlanItem[]; skipped: { userId: string; reason: string }[] } {
  const items: CutoverPlanItem[] = []
  const pool: PoolPlanItem[] = []
  const skipped: { userId: string; reason: string }[] = []
  for (const r of backup.rows) {
    if (!r.sandbox_id) continue // never had a machine
    const to = resolveDstApp(r.sandbox_id, namemap)
    if (!to) { skipped.push({ userId: r.user_id, reason: `no namemap entry for ${r.sandbox_id}` }); continue }
    const swap = (u: string | null) => (u ? u.split(r.sandbox_id as string).join(to) : u)
    items.push({
      userId: r.user_id,
      from: r.sandbox_id,
      to,
      patch: {
        sandbox_id: to,
        server_url: swap(r.server_url),
        sandbox_url: swap(r.sandbox_url),
        ...rowDefaults(r, 'cloud'),
      },
    })
  }
  for (const p of backup.pool ?? []) {
    const to = resolveDstApp(p.app_name, namemap)
    if (!to) { skipped.push({ userId: `pool:${p.id}`, reason: `no namemap entry for pool app ${p.app_name}` }); continue }
    pool.push({ id: p.id, from: p.app_name, to })
  }
  return { items, pool, skipped }
}

function rowMatches(row: InstanceRow | undefined, p: RowPatch): boolean {
  return !!row && row.sandbox_id === p.sandbox_id && row.server_url === p.server_url && row.sandbox_url === p.sandbox_url
}

export type CommitOptions = {
  backup: Backup | null | undefined
  /** The server secret the backup hash was keyed with. */
  secret: string
  namemap: NameMap
  store: CutoverStore
  /** True when the running deploy already serves the destination org (its org slug is the new one and its token finds the first planned machine). */
  deployLive: (items: CutoverPlanItem[]) => Promise<boolean>
  /** Consecutive clean re-reads required before reporting done. */
  stableReads?: number
  maxRounds?: number
  sleep?: (ms: number) => Promise<void>
}

export type CommitResult = { applied: string[]; repaired: string[]; pool: number; skipped: { userId: string; reason: string }[] }

export async function commitCutover(o: CommitOptions): Promise<CommitResult> {
  if (!backupIsValid(o.backup, o.secret)) throw new CutoverRefusal('no-backup', 'Cutover needs a row backup taken first')
  const live = await o.store.listInstances()
  const backup = o.backup
  const { items, pool: poolItems, skipped } = planCutover(backup, o.namemap)
  // The backup must match the table now: a row it lacks, or one whose machine changed since, cannot be repaired if a 404 clears it.
  const planned = new Map(items.map((it) => [it.userId, it.to]))
  const uncovered = live.filter((r) => {
    if (!r.sandbox_id) return false
    const b = backup.rows.find((x) => x.user_id === r.user_id)
    return !b || (b.sandbox_id !== r.sandbox_id && planned.get(r.user_id) !== r.sandbox_id)
  })
  const poolSeen = new Set(poolItems.flatMap((p) => [String(p.id)]))
  const poolUncovered = (await o.store.listPool()).filter((p) => !poolSeen.has(String(p.id)) && !(backup.pool ?? []).some((b) => String(b.id) === String(p.id)))
  if (uncovered.length || poolUncovered.length) throw new CutoverRefusal('backup-mismatch', `Backup no longer matches ${uncovered.length + poolUncovered.length} row(s); take a new one`)
  if (!items.length && !poolItems.length) throw new CutoverRefusal('nothing-to-flip', 'The backup has no row to flip (all skipped or empty); check the namemap')
  if (!(await o.deployLive(items))) throw new CutoverRefusal('not-live', 'The new deploy is not serving yet; flipping rows now would wipe them')

  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  const need = o.stableReads ?? 3
  const rounds = o.maxRounds ?? 20
  const applied = new Set<string>()
  const repaired = new Set<string>()
  let clean = 0
  for (let i = 0; i < rounds && clean < need; i++) {
    const rows = await o.store.listInstances()
    const byUser = new Map(rows.map((r) => [r.user_id, r]))
    let wrote = false
    for (const it of items) {
      const row = byUser.get(it.userId)
      if (rowMatches(row, it.patch)) continue
      if (applied.has(it.userId)) repaired.add(it.userId) // it was right once and got cleared again
      await o.store.updateInstance(it.userId, it.patch)
      applied.add(it.userId)
      wrote = true
    }
    const poolNow = new Map((await o.store.listPool()).map((p) => [String(p.id), p.app_name]))
    for (const it of poolItems) {
      if (!poolNow.has(String(it.id)) || poolNow.get(String(it.id)) === it.to) continue
      await o.store.updatePool(it.id, it.to)
      wrote = true
    }
    clean = wrote ? 0 : clean + 1
    if (clean < need) await sleep(2000)
  }
  if (clean < need) throw new CutoverRefusal('unstable', 'Rows did not stay correct; roll back with the backup')
  return { applied: [...applied], repaired: [...repaired], pool: poolItems.length, skipped }
}

/** Rollback: write each backed-up row back, keyed by user_id, and each pool row's app name. */
export async function restoreBackup(backup: Backup, secret: string, store: CutoverStore): Promise<number> {
  if (!backupIsValid(backup, secret)) throw new CutoverRefusal('no-backup', 'No valid backup to restore')
  let n = 0
  for (const r of backup.rows) {
    if (!r.sandbox_id) continue
    await store.updateInstance(r.user_id, { sandbox_id: r.sandbox_id, server_url: r.server_url, sandbox_url: r.sandbox_url, ...rowDefaults(r) })
    n++
  }
  for (const p of backup.pool) await store.updatePool(p.id, p.app_name)
  return n
}
