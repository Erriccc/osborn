/**
 * project-backlog.ts — the per-project backlog (#462): a local, per-folder view of the follow-through ledgers.
 *
 * Source of truth is the project's own `osb/<session>/loops.jsonl` files (loops-ledger.ts), so every folder has a
 * backlog whether or not it has a repo, and nothing leaves the machine here. Items from every session of the project
 * are merged by `loopKey` (same ask said twice = one row). State machine, one `backlog_state` record per change:
 * open → in_progress → done | dismissed. Three handlers move an item, all through this module's records:
 * `session` (handled in the conversation), `loop` (a background agent loop; `started` closes a queued item and
 * counts as it), `issue` (sent out: the ledger's `filed` url is kept on the row). Delegated-work rows and raw
 * prompts are never backlog items.
 */
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { appendLoopRecord, foldLoops, getLoopsPath, listLedgers, loopKey, readLoopRecordsAt, type LoopItem, type LoopKind, type LoopRecord } from './loops-ledger.js'

export type BacklogState = 'open' | 'in_progress' | 'done' | 'dismissed'
export type BacklogHandler = 'session' | 'loop' | 'issue'
export const BACKLOG_STATES: BacklogState[] = ['open', 'in_progress', 'done', 'dismissed']
export const BACKLOG_HANDLERS: BacklogHandler[] = ['session', 'loop', 'issue']

export interface BacklogItem {
  /** `loopKey` of kind + text: stable across sessions. */
  key: string
  /** The ledger item ids this row covers (one per session that recorded it). */
  ids: string[]
  kind: LoopKind
  text: string
  source: 'explicit' | 'inferred'
  at: string
  state: BacklogState
  handler?: BacklogHandler
  issueUrl?: string
}

const NOT_ITEMS = new Set<string>(['session', 'prompt', 'recapped', 'filed', 'judged', 'held', 'backlog_state'])

/** Allowed moves: open → in_progress|done|dismissed, in_progress → open|done|dismissed, a finished item may be reopened. */
export function canMove(from: BacklogState, to: BacklogState): boolean {
  return from !== to && BACKLOG_STATES.includes(to)
}

/** One session ledger's rows: its item state, from the item fold plus the last `backlog_state` / `started` record per id. */
function rowsOf(records: LoopRecord[]): Array<{ item: LoopItem; state: BacklogState; handler?: BacklogHandler }> {
  const last = new Map<string, LoopRecord>()
  const moved = new Map<string, LoopRecord>()
  for (const r of records) {
    if (!r.id) continue
    if (r.kind === 'backlog_state') moved.set(r.id, r)
    else if (!NOT_ITEMS.has(r.kind)) last.set(r.id, r)
  }
  const out: Array<{ item: LoopItem; state: BacklogState; handler?: BacklogHandler }> = []
  for (const item of foldLoops(records).values()) {
    // Delegated work is tracked for delivery (work ledger), not a backlog entry; a sub-agent run is its own record.
    if (!item.fg || !item.text || item.kind.startsWith('work_')) continue
    const m = moved.get(item.id)
    let state: BacklogState = item.open ? 'open' : 'done'
    let handler: BacklogHandler | undefined
    if (last.get(item.id)?.kind === 'started') { state = 'in_progress'; handler = 'loop' }
    if (item.kind === 'dispatch_started' && item.open) { state = 'in_progress'; handler = 'loop' }
    if (item.filedUrl) { handler = 'issue'; if (state === 'open') state = 'in_progress' }
    // An explicit move is newer than the derived state only when it was recorded after the item's last change.
    if (m && (!last.get(item.id) || m.at >= last.get(item.id)!.at) && m.status && BACKLOG_STATES.includes(m.status as BacklogState)) {
      state = m.status as BacklogState
      if (m.handler && BACKLOG_HANDLERS.includes(m.handler)) handler = m.handler
    }
    out.push({ item, state, ...(handler ? { handler } : {}) })
  }
  return out
}

const RANK: Record<BacklogState, number> = { in_progress: 0, open: 1, done: 2, dismissed: 3 }

/** Merge the rows of several ledgers: one row per key; the most advanced state wins among open and in_progress, a finished one only if every copy is finished. */
export function mergeBacklog(ledgers: LoopRecord[][]): BacklogItem[] {
  const byKey = new Map<string, BacklogItem>()
  for (const records of ledgers) {
    for (const { item, state, handler } of rowsOf(records)) {
      const key = loopKey(item.kind, item.text)
      const prev = byKey.get(key)
      if (!prev) {
        byKey.set(key, { key, ids: [item.id], kind: item.kind, text: item.text, source: item.source, at: item.at, state, ...(handler ? { handler } : {}), ...(item.filedUrl ? { issueUrl: item.filedUrl } : {}) })
        continue
      }
      if (!prev.ids.includes(item.id)) prev.ids.push(item.id)
      if (item.source === 'explicit') prev.source = 'explicit'
      if (item.at < prev.at) prev.at = item.at
      if (item.filedUrl && !prev.issueUrl) prev.issueUrl = item.filedUrl
      if (RANK[state] < RANK[prev.state]) { prev.state = state; if (handler) prev.handler = handler }
      else if (!prev.handler && handler) prev.handler = handler
    }
  }
  return [...byKey.values()].sort((a, b) => RANK[a.state] - RANK[b.state] || b.at.localeCompare(a.at) || a.key.localeCompare(b.key))
}

/** The ledgers of one project folder (its `osb` dir under Claude's project store). */
function projectLedgerPaths(cwd: string): Array<{ sessionId: string; path: string }> {
  const osb = dirname(dirname(getLoopsPath('_', cwd)))
  let sessions: string[] = []
  try { sessions = readdirSync(osb) } catch { return [] }
  return sessions.map((sessionId) => ({ sessionId, path: join(osb, sessionId, 'loops.jsonl') })).filter((l) => existsSync(l.path))
}

/** The backlog of the project folder `cwd`: every session's ledger, merged. A folder with no ledgers has an empty backlog. */
export function readProjectBacklog(cwd: string): BacklogItem[] {
  return mergeBacklog(projectLedgerPaths(cwd).map((l) => readLoopRecordsAt(l.path)))
}

/** Move an item (by backlog `key`) to a state, recorded in every session ledger that holds it. Returns how many were written; 0 when the key is unknown or the move is refused. */
export function setBacklogState(cwd: string, key: string, to: BacklogState, handler?: BacklogHandler): number {
  const ledgers = projectLedgerPaths(cwd)
  const current = mergeBacklog(ledgers.map((l) => readLoopRecordsAt(l.path))).find((i) => i.key === key)
  if (!current || !canMove(current.state, to)) return 0
  let n = 0
  for (const l of ledgers) {
    for (const { item } of rowsOf(readLoopRecordsAt(l.path))) {
      if (loopKey(item.kind, item.text) !== key) continue
      if (appendLoopRecord(l.sessionId, cwd, { kind: 'backlog_state', id: item.id, status: to, ...(handler ? { handler } : {}) })) n++
    }
  }
  return n
}

/** Where an item goes: the user's own conversation or a local loop stay on this machine; an issue leaves it. */
export type BacklogSink = BacklogHandler

/**
 * Order a batch handed out at once (#462): private and local work first (session, then loop), outbound issues last;
 * inside a sink the user's own asks, then the oldest. Stable and pure.
 */
export function orderForDispatch<T extends { sink: BacklogSink; source?: 'explicit' | 'inferred'; at?: string }>(batch: T[]): T[] {
  const sinkRank: Record<BacklogSink, number> = { session: 0, loop: 1, issue: 2 }
  return batch
    .map((b, i) => ({ b, i }))
    .sort((x, y) =>
      sinkRank[x.b.sink] - sinkRank[y.b.sink]
      || (x.b.source === 'explicit' ? 0 : 1) - (y.b.source === 'explicit' ? 0 : 1)
      || (x.b.at ?? '').localeCompare(y.b.at ?? '')
      || x.i - y.i)
    .map((x) => x.b)
}

/** Every project that has a backlog on this machine, by the cwd its ledgers recorded. */
export function projectsWithBacklog(): string[] {
  return [...new Set(listLedgers().map((l) => l.cwd).filter((c): c is string => !!c))]
}
