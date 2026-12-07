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
import { statSync } from 'node:fs'
import { appendLoopRecord, foldLoops, isParkedId, itemKey, LOCAL_UNTIL_FILED_KINDS, projectLedgers, queuedLoopRecord, readLoopRecordsAt, type BacklogHandler, type LoopItem, type LoopKind, type LoopRecord } from './loops-ledger.js'

type BacklogState = 'open' | 'in_progress' | 'done' | 'dismissed'
const BACKLOG_STATES: BacklogState[] = ['open', 'in_progress', 'done', 'dismissed']
const BACKLOG_HANDLERS: BacklogHandler[] = ['session', 'loop', 'issue']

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

const NOT_ITEMS = new Set<string>(['session', 'prompt', 'recapped', 'filed', 'judged', 'held', 'backlog_state', 'dispatch_started', 'dispatch_stopped', 'dispatch_severed'])

/** One session ledger's rows: its item state, from the item fold plus the last `backlog_state` / `started` record per id. */
function rowsOf(records: LoopRecord[], includeLocal = false): Array<{ item: LoopItem; state: BacklogState; handler?: BacklogHandler }> {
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
    // An unfiled plan file is not pending work (as in the recap): incognito never files it.
    if (!includeLocal && LOCAL_UNTIL_FILED_KINDS.has(item.kind) && !item.filedUrl) continue
    if (!item.fg || !item.text || item.kind.startsWith('work_') || item.kind.startsWith('dispatch_') || isParkedId(item.id)) continue
    const m = moved.get(item.id)
    let state: BacklogState = item.open ? 'open' : 'done'
    let handler: BacklogHandler | undefined
    if (last.get(item.id)?.kind === 'started') { state = 'in_progress'; handler = 'loop' }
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
/** List order: open first, then what is already being handled. */
const LIST_ORDER: Record<BacklogState, number> = { open: 0, in_progress: 1, done: 2, dismissed: 3 }

/** Merge the rows of several ledgers: one row per key; the most advanced state wins among open and in_progress, a finished one only if every copy is finished. */
export function mergeBacklog(ledgers: LoopRecord[][], includeLocal = false): BacklogItem[] {
  const byKey = new Map<string, BacklogItem>()
  for (const records of ledgers) {
    for (const { item, state, handler } of rowsOf(records, includeLocal)) {
      const key = itemKey(item)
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
  return [...byKey.values()].sort((a, b) => LIST_ORDER[a.state] - LIST_ORDER[b.state] || b.at.localeCompare(a.at) || a.key.localeCompare(b.key))
}

/**
 * Order a batch handed out at once (#462): the user's own asks first, then the oldest. Stable and pure. (Every caller
 * hands out one kind of work, so there is no local-before-outbound rank.)
 */
export function orderForDispatch<T extends { source?: 'explicit' | 'inferred'; at?: string }>(batch: T[]): T[] {
  return batch
    .map((b, i) => ({ b, i }))
    .sort((x, y) =>
      (x.b.source === 'explicit' ? 0 : 1) - (y.b.source === 'explicit' ? 0 : 1)
      || (x.b.at ?? '').localeCompare(y.b.at ?? '')
      || x.i - y.i)
    .map((x) => x.b)
}

/** An item the user dismissed or finished, or that is filed as an issue, whatever its state: it is closed for good. */
export function isSettled(i: Pick<BacklogItem, 'state' | 'issueUrl'>): boolean {
  return i.state === 'dismissed' || i.state === 'done' || !!i.issueUrl
}

/**
 * Whether the queued item for `instruction` is still wanted in the project's backlog: closed only by a row found there
 * that is dismissed, done or filed as an issue (at any time, for the same text). No row found (its ledger is outside the
 * newest-ledgers window) counts as open. An older session's `started` record (in progress) does not close a re-queued identical item.
 */
export function isQueuedOpen(cwd: string, project: string, instruction: string): boolean {
  const rec = queuedLoopRecord(instruction, project)
  const key = itemKey({ kind: rec.kind, id: rec.id!, text: rec.text ?? '' })
  const row = readProjectBacklog(cwd).find((i) => i.key === key)
  return !row || !isSettled(row)
}

/** The newest session ledgers of a project: a long-lived folder is read in bounded time on the HTTP handler. */
const MAX_LEDGERS = 40
function recentLedgers(cwd: string) {
  const mtime = (p: string): number => { try { return statSync(p).mtimeMs } catch { return 0 } }
  return projectLedgers(cwd).sort((a, b) => mtime(b.path) - mtime(a.path)).slice(0, MAX_LEDGERS)
}

/** The backlog of the project folder `cwd`: its newest session ledgers, merged. A folder with no ledgers has an empty backlog. */
export function readProjectBacklog(cwd: string, includeLocal = false): BacklogItem[] {
  return mergeBacklog(recentLedgers(cwd).map((l) => readLoopRecordsAt(l.path)), includeLocal)
}

/** Move an item (by backlog `key`) to a state, recorded in every session ledger that holds it. Returns how many were written; 0 when the key is unknown or the move is refused. */
export function setBacklogState(cwd: string, key: string, to: BacklogState, handler?: BacklogHandler): number {
  const ledgers = recentLedgers(cwd)
  const current = mergeBacklog(ledgers.map((l) => readLoopRecordsAt(l.path))).find((i) => i.key === key)
  if (!current || current.state === to) return 0
  let n = 0
  for (const l of ledgers) {
    for (const { item } of rowsOf(readLoopRecordsAt(l.path))) {
      if (itemKey(item) !== key) continue
      if (appendLoopRecord(l.sessionId, cwd, { kind: 'backlog_state', id: item.id, status: to, ...(handler ? { handler } : {}) })) n++
    }
  }
  return n
}

