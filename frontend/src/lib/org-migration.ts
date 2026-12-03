import { createHmac } from 'node:crypto'

/**
 * org-migration.ts — the pure half of the admin "Migrate org" flow (#863, #507).
 *
 * Cutover is wipe-proof: while the serving token's org differs from the app
 * names in the DB, GET /api/sandbox 404s and clears instances.sandbox_id. So
 * the flip is keyed by user_id from a row backup, re-applies the right name to
 * a row that was already cleared, and re-checks until the rows stay put. It
 * refuses to run without a backup that covers every row it would touch, and
 * without proof the new deploy is live: the deploy's own Fly token must see one
 * destination app (a typed-in app name proves nothing). Reference: .claude/skills/org-migration.
 */

export type InstanceRow = {
  user_id: string
  sandbox_id: string | null
  server_url: string | null
  sandbox_url: string | null
  instance_type?: string | null
  sandbox_status?: string | null
}

export type RowPatch = {
  sandbox_id: string
  server_url: string | null
  sandbox_url: string | null
  instance_type: string
  sandbox_status: string
}

/** machine_pool rows hold an app name too: left on the old org they would hand out apps the new token cannot see. */
export type PoolRow = { id: string; app_name: string }

export interface CutoverStore {
  /** Every instances row, including ones a 404 already cleared. */
  listInstances(): Promise<InstanceRow[]>
  updateInstance(userId: string, patch: RowPatch): Promise<void>
  listPool(): Promise<PoolRow[]>
  updatePool(id: string, appName: string): Promise<void>
}

export type Backup = { takenAt: string; rows: InstanceRow[]; pool: PoolRow[]; hash: string }

export class CutoverRefusal extends Error {
  constructor(public code: 'no-backup' | 'backup-mismatch' | 'not-live' | 'unstable' | 'collision', message: string) {
    super(message)
    this.name = 'CutoverRefusal'
  }
}

const DST_SUFFIX = '-k'

export type NameMap = Record<string, string>

/** src app -> dst app. The namemap wins (pool apps need fresh names); sprites use the idempotent transform. */
function resolveDstApp(src: string, namemap: NameMap, suffix = DST_SUFFIX): string | null {
  if (namemap[src]) return namemap[src]
  if (src.includes('-pool-')) return null
  if (src.endsWith(suffix)) return src
  return src.replace(/-n$/, '') + suffix
}

/** Keyed with a server secret so a client cannot forge a backup it then asks to restore. */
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
  }))
  const keptPool = pool.map((p) => ({ id: p.id, app_name: p.app_name }))
  return { takenAt: now.toISOString(), rows: kept, pool: keptPool, hash: hashBackup(kept, keptPool, secret) }
}

/** True only for a non-empty backup whose hash matches its rows. */
export function backupIsValid(b: Backup | null | undefined, secret: string): b is Backup {
  return !!b && Array.isArray(b.rows) && Array.isArray(b.pool) && b.rows.length > 0 && typeof b.hash === 'string' && !!secret && b.hash === hashBackup(b.rows, b.pool, secret)
}

export type CutoverPlanItem = { userId: string; from: string; to: string; patch: RowPatch }
export type PoolPlanItem = { id: string; from: string; to: string }
type Skipped = { userId: string; reason: string }

/** What the flip would write, from the backup alone (never from live rows, which may be cleared). */
export function planCutover(backup: Backup, namemap: NameMap): { items: CutoverPlanItem[]; pool: PoolPlanItem[]; skipped: Skipped[] } {
  const items: CutoverPlanItem[] = []
  const pool: PoolPlanItem[] = []
  const skipped: Skipped[] = []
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
        instance_type: r.instance_type || 'cloud',
        sandbox_status: r.sandbox_status && r.sandbox_status !== 'none' ? r.sandbox_status : 'stopped',
      },
    })
  }
  for (const p of backup.pool) {
    const to = resolveDstApp(p.app_name, namemap)
    if (!to) { skipped.push({ userId: `pool:${p.id}`, reason: `no namemap entry for ${p.app_name}` }); continue }
    pool.push({ id: p.id, from: p.app_name, to })
  }
  return { items, pool, skipped }
}

function rowMatches(row: InstanceRow | undefined, p: RowPatch): boolean {
  return !!row && row.sandbox_id === p.sandbox_id && row.server_url === p.server_url && row.sandbox_url === p.sandbox_url
}

export type CommitOptions = {
  backup: Backup | null | undefined
  namemap: NameMap
  store: CutoverStore
  /** Secret that keys the backup hash. */
  secret: string
  /** True when the running deploy's own Fly token can see this destination app, i.e. it already serves the new org. */
  deployLive: (probeApp: string) => Promise<boolean>
  /** Consecutive clean re-reads required before reporting done. */
  stableReads?: number
  maxRounds?: number
  sleep?: (ms: number) => Promise<void>
}

export type CommitResult = { applied: string[]; repaired: string[]; pool: number; skipped: Skipped[] }

export async function commitCutover(o: CommitOptions): Promise<CommitResult> {
  if (!backupIsValid(o.backup, o.secret)) throw new CutoverRefusal('no-backup', 'Cutover needs a row backup taken first')
  const live = await o.store.listInstances()
  const liveIds = new Set(live.map((r) => r.user_id))
  const backup = o.backup
  const { items, pool, skipped } = planCutover(backup, o.namemap)
  const targets = new Set<string>()
  for (const it of items) {
    if (targets.has(it.to)) throw new CutoverRefusal('collision', `Two users map to ${it.to}; fix the name map`)
    targets.add(it.to)
  }
  // The backup must cover what is in the table now: a row it lacks cannot be repaired if a 404 clears it.
  const uncovered = [...liveIds].filter((id) => live.find((r) => r.user_id === id)?.sandbox_id && !backup.rows.some((b) => b.user_id === id))
  if (uncovered.length) throw new CutoverRefusal('backup-mismatch', `Backup is missing ${uncovered.length} row(s); take a new one`)
  const probe = items[0]?.to ?? pool[0]?.to
  if (probe && !(await o.deployLive(probe))) throw new CutoverRefusal('not-live', 'The new deploy cannot see the new org yet; flipping rows now would wipe them')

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
    const poolNow = new Map((await o.store.listPool()).map((p) => [p.id, p.app_name]))
    for (const p of pool) {
      if (poolNow.get(p.id) === p.to) continue
      await o.store.updatePool(p.id, p.to)
      wrote = true
    }
    clean = wrote ? 0 : clean + 1
    if (clean < need) await sleep(2000)
  }
  if (clean < need) throw new CutoverRefusal('unstable', 'Rows did not stay correct; roll back with the backup')
  return { applied: [...applied], repaired: [...repaired], pool: pool.length, skipped }
}

/** Rollback: write each backed-up row back, keyed by user_id, and the pool app names by id. */
export async function restoreBackup(backup: Backup, store: CutoverStore, secret: string): Promise<number> {
  if (!backupIsValid(backup, secret)) throw new CutoverRefusal('no-backup', 'No valid backup to restore')
  let n = 0
  for (const r of backup.rows) {
    if (!r.sandbox_id) continue
    await store.updateInstance(r.user_id, {
      sandbox_id: r.sandbox_id,
      server_url: r.server_url,
      sandbox_url: r.sandbox_url,
      instance_type: r.instance_type || 'cloud',
      sandbox_status: r.sandbox_status || 'stopped',
    })
    n++
  }
  for (const p of backup.pool) await store.updatePool(p.id, p.app_name)
  return n
}
