/**
 * loops-ledger.ts — follow-through (#378): the per-session ledger of open items.
 *
 * Hooks append small JSON lines to `{osbDir}/loops.jsonl` with no model involved:
 * the user's own asks, todo and task changes, sub-agent dispatches that never
 * stopped, unanswered questions, unsettled permission requests, refused
 * background sessions, work cut off by the tool-call limit and plan, spec,
 * findings, decision or design files written to the session workspace (recorded on Write only: an Edit or MultiEdit
 * before the flush leaves the last Write's title and text). Folding the lines
 * gives the items still open; the flush worker files those as GitHub issues
 * through the frontend and appends `filed`, and the next session start recaps
 * up to three of them (`recapped`).
 *
 * Who said it matters: every record carries an `origin`. Only a verbatim ask in
 * the user's own prompt (`user_mic`) is `explicit`; meeting, phone, tool and
 * system text is always `inferred`. Only the foreground voice session's records
 * (`fg`) are ever filed; background slots keep theirs local.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getSidecarPath } from './session-store.js'
import { appendJsonlLine, readJsonlLines } from './jsonl-sidecar.js'
import { acquireLock, claudeDir, releaseLock } from './content/lens-paths.js'
import { clip } from './content/lens-ingest.js'
import { terms } from './stopwords.js'
import { envFlagUnlessOff } from './env-keys.js'
import { githubIssueBase } from './steward-verdict.js'
import { projectIdFor } from './project-id.js'
import type { TangentSnapshot } from './tangent-snapshot.js'
import type { TestedChangeDetail } from './tested-change.js'

const LOOPS_FILE = 'loops.jsonl'
export const LOOPS_LOCK = 'loops.flush.lock'
// Shorter than the startup drain's delay (index.ts, 120s after boot): a worker killed with the
// machine (Fly stop) leaves a lock that the next boot's drain can already replace.
export const LOOPS_LOCK_TTL_MS = 90_000
/** Held in the project's `osb` folder while a recap picks and marks items, so two session starts cannot announce the same ones. */
const RECAP_LOCK = 'loops.recap.lock'
/** One appendFileSync under this size is a single O_APPEND write. */
export const MAX_LINE_BYTES = 4000
/** Raw prompts are kept as evidence up to this many bytes. */
export const MAX_PROMPT_BYTES = 3500
/** An item's text is a short paraphrase, never a long transcript quote. */
export const MAX_ITEM_CHARS = 200
const RECAP_MAX = 3
/** A work row that was never delivered is dropped after this long, so a stuck row cannot linger. */
export const WORK_TTL_MS = 6 * 60 * 60 * 1000
/** Surfaced at most this often per row and this many times, then it waits for the recap. */
const WORK_SURFACE_MAX = 2
export const WORK_SURFACE_GAP_MS = 2 * 60 * 1000
/** A result must be this old before it is surfaced: the turn that received it gets to report it first. */
const WORK_SETTLE_MS = 10 * 1000
/** A result is only surfaced while it is this fresh (the TTL above only drops rows). */
export const WORK_SURFACE_WINDOW_MS = 20 * 60 * 1000
/** At most one surfaced notice per this gap, and this many per hour. */
const WORK_NOTICE_GAP_MS = 5 * 60 * 1000
const WORK_NOTICE_PER_HOUR = 3
/** Delegation tracking is on by default (#686, foreground session only, see `recordWork`); OSBORN_WORK_LEDGER=off|0|false|no is the kill switch. */
export const workLedgerEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => envFlagUnlessOff(env.OSBORN_WORK_LEDGER)

export type LoopOrigin = 'user_mic' | 'meeting' | 'phone' | 'tool' | 'system'
export type LoopSource = 'explicit' | 'inferred'

/** Who handles a backlog item (project-backlog.ts). */
export type BacklogHandler = 'session' | 'loop' | 'issue'

export type LoopKind =
  | 'session' | 'prompt' | 'ask' | 'point' | 'point_addressed' | 'point_surfaced'
  | 'todo' | 'todo_status' | 'task' | 'task_status'
  | 'dispatch_started' | 'dispatch_stopped' | 'dispatch_severed'
  | 'steward_block' | 'steward_clear'
  | 'question' | 'question_answered'
  | 'permission_pending' | 'permission_settled'
  | 'slot_refused' | 'budget_denied' | 'open_loop' | 'queued' | 'started'
  | 'plan_file' | 'tested_change' | 'tangent' | 'correction'
  | 'filed' | 'recapped' | 'held' | 'judged' | 'backlog_state'
  | 'work_opened' | 'work_result' | 'work_surfaced' | 'work_delivered' | 'work_dropped'

export interface LoopRecord {
  v: 1
  at: string
  kind: LoopKind
  /** The item this record opens or changes. */
  id?: string
  text?: string
  /** `plan_file`: the file's opening lines, kept for the issue body (private repos only; redacted again on the way out). */
  body?: string
  /** `tested_change`: the issue's steps, done-when, test files and what is left (tested-change.ts). */
  detail?: TestedChangeDetail
  /** `tangent`: decisions, open questions and running work when a thread was parked (tangent-snapshot.ts). */
  snapshot?: TangentSnapshot
  source?: LoopSource
  origin?: LoopOrigin
  /** Written by the foreground voice session: the only records that may file. */
  fg?: boolean
  turn?: number
  status?: string
  by?: 'user' | 'abort' | WorkDelivery
  url?: string
  cwd?: string
  /** `queued`: the instruction itself, kept to start it later (`text` is a short title). */
  instruction?: string
  /** `backlog_state`: who moved the item (project-backlog.ts); `status` holds the new state. */
  handler?: BacklogHandler
  /** `held` (older records): the repo that held the item back (public or unknown visibility). */
  repo?: string
  /** `held`: why the server kept it off GitHub (#653). */
  why?: 'security' | 'public' | 'unjudged'
  /** The project the record belongs to (project-id.ts), stamped on append; the server link is stored under it (#653). */
  projectId?: string
  truncated?: boolean
  /** `work_*`: who holds the work ('main', 'local:<role>', 'local:<project>'), its role, how it was sent. */
  owner?: string
  role?: string
  via?: WorkVia
  /** `work_result`: what came back, short, secrets redacted. */
  result?: string
  /** `work_dropped`: why it was closed without delivery. */
  reason?: string
  /** `work_opened`: what the user was asking when the work started (their thread), short, redacted. */
  thread?: string
}

export type WorkVia = 'task' | 'dispatch'
export type WorkDelivery = 'spoken' | 'shown' | 'phone' | 'seen'
export type WorkState = 'opened' | 'result_ready' | 'delivered' | 'dropped'

export type LoopRecordInput = Omit<LoopRecord, 'v' | 'at'> & { at?: string }

export interface LoopItem {
  id: string
  kind: LoopKind
  text: string
  source: LoopSource
  origin: LoopOrigin
  fg: boolean
  turn?: number
  at: string
  open: boolean
  /** `plan_file`: the newest excerpt of the file. */
  body?: string
  /** `plan_file`: rewritten since its issue was filed, so the issue is out of date until the next flush updates it. */
  stale?: boolean
  detail?: TestedChangeDetail
  snapshot?: TangentSnapshot
  filedUrl?: string
  filedAt?: string
  recapped?: boolean
  /** The issue filer decided not to file it (finished, noise or already handled): never judged again. */
  judged?: boolean
  /** `work_*` rows only: derived by the fold. */
  state?: WorkState
  owner?: string
  role?: string
  via?: WorkVia
  result?: string
  resultAt?: string
  surfaced?: number
  lastSurfacedAt?: string
  /** `work_*` rows only: the user's thread when the work opened. */
  thread?: string
  /** From the opening record (#653); older ledgers have none, and the flush uses the cwd's. */
  projectId?: string
}

// ── Pure helpers ────────────────────────────────────────────────────────────

/** The key of a ledger item across sessions: a plan file by its id (its text changes on every rewrite), else by kind and text. */
export function itemKey(item: { kind: string; id: string; text: string }): string {
  return item.kind === 'plan_file' ? loopKey('plan_file', item.id) : loopKey(item.kind, item.text)
}

/** 12 hex of sha256 over kind + normalized text: stable under case and punctuation. */
export function loopKey(kind: string, text: string): string {
  const norm = `${kind}:${(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`
  return createHash('sha256').update(norm).digest('hex').slice(0, 12)
}

/** Who a prompt came from. Anything tagged like `[MEETING`, `[SYSTEM`, `[CONTEXT` is never the user's own ask. */
export function classifyPromptOrigin(text: string, opts: { phone?: boolean } = {}): LoopOrigin {
  const t = String(text || '').trimStart()
  if (/^\[MEETING\b/i.test(t)) return 'meeting'
  if (opts.phone) return 'phone'
  if (/^\[[A-Z][A-Z0-9 _-]*(?:\]|\s|—|:)/.test(t)) return 'system'
  return 'user_mic'
}

const ASK_RE = /\b(remind me|don'?t (?:let me )?forget|do not forget|let'?s not forget|remember to|(?:we|i) still need to|still have to|follow up (?:on|with)|note to self|make a note|add (?:this|that|it) to (?:the|my|our) (?:list|backlog|todos?)|(?:later|eventually|at some point),? (?:we|i) should|(?:we|i) should (?:later|eventually|at some point)|to-?do:)/i

/** The user's own asks in a prompt, verbatim sentences, capped. Only meaningful for user_mic prompts. */
export function extractAsks(text: string, max = 3): string[] {
  const out: string[] = []
  for (const raw of String(text || '').split(/(?<=[.!?])\s+|\n+/)) {
    const s = raw.replace(/\s+/g, ' ').trim()
    if (s.length < 6 || !ASK_RE.test(s)) continue
    out.push(s.length > MAX_ITEM_CHARS ? s.slice(0, MAX_ITEM_CHARS - 1) + '…' : s)
    if (out.length >= max) break
  }
  return out
}

/** One todo-list snapshot diff: new items and status changes, keyed by content. */
export function diffTodos(
  prev: Map<string, string> | undefined,
  todos: Array<{ content?: unknown; status?: unknown }>,
): { next: Map<string, string>; changes: Array<{ content: string; from?: string; to: string }> } {
  const next = new Map<string, string>()
  const changes: Array<{ content: string; from?: string; to: string }> = []
  for (const t of Array.isArray(todos) ? todos : []) {
    const content = typeof t?.content === 'string' ? t.content.trim() : ''
    const status = typeof t?.status === 'string' ? t.status : 'pending'
    if (!content) continue
    next.set(content, status)
    const from = prev?.get(content)
    if (from !== status) changes.push({ content, ...(from ? { from } : {}), to: status })
  }
  return { next, changes }
}

const OPENS: Partial<Record<LoopKind, (r: LoopRecord) => boolean>> = {
  ask: () => true,
  // A point of a long turn (#455), its own kind so a build without it skips it; closed when the reply covered it.
  point: () => true,
  point_addressed: () => false,
  // The point was brought back once at a pause (#455): still open, never brought back twice. Old builds skip the kind.
  point_surfaced: () => true,
  todo: (r) => r.status !== 'completed',
  todo_status: (r) => r.status === 'pending' || r.status === 'in_progress',
  task: (r) => r.status !== 'completed' && r.status !== 'deleted',
  task_status: (r) => r.status === 'pending' || r.status === 'in_progress',
  dispatch_started: () => true,
  dispatch_stopped: () => false,
  // Cut off by an interrupt or a close: SubagentStop never fires, the work did not finish.
  dispatch_severed: () => true,
  steward_block: () => true,
  steward_clear: () => false,
  question: () => true,
  question_answered: () => false,
  permission_pending: () => true,
  // Settled by an abort is NOT an answer: it stays open.
  permission_settled: (r) => r.by !== 'user',
  slot_refused: () => true,
  budget_denied: () => true,
  open_loop: () => true,
  // A plan, spec or findings file written to the session workspace (#451): open until filed as an issue.
  plan_file: () => true,
  // A change the tester tested (#373): open until filed as a user-facing issue (an unfinished one stays open there).
  tested_change: () => true,
  // A user correction repeated across sessions (#845): open until filed as an issue.
  correction: () => true,
  // A parked thread with its snapshot (#884): open until filed as an issue.
  tangent: () => true,
  // An instruction that found no free background slot: startable later, open until filed.
  queued: () => true,
  // The queued item was sent (the hub's dispatch matched it): closed, so it is neither offered nor filed.
  started: () => false,
  // Delegated work (work ledger): open until its result is delivered or it is dropped, never by the run merely stopping.
  work_opened: () => true,
  work_result: () => true,
  work_surfaced: () => true,
  work_delivered: () => false,
  work_dropped: () => false,
}

const WORK_STATE: Partial<Record<LoopKind, WorkState>> = {
  work_opened: 'opened', work_result: 'result_ready', work_delivered: 'delivered', work_dropped: 'dropped',
}
/** Old builds ignore these kinds (no OPENS entry), so a mixed fleet shares one ledger safely. */
export const isWorkKind = (k: string): boolean => k.startsWith('work_')

/** Kinds carrying their own sections: a rewrite keeps the newest text until filed, and the recap never lists them unfiled. */
export const SECTIONED_KINDS: ReadonlySet<string> = new Set(['plan_file', 'tested_change', 'tangent', 'correction'])
/** Kinds the user's Backlog close or a filing settles for good: a rewrite never reopens them, and incognito keeps them out of the Backlog until filed. */
export const LOCAL_UNTIL_FILED_KINDS: ReadonlySet<string> = new Set(['plan_file', 'tangent', 'correction'])
/** Inferred kinds a public-mode flush files although they are not the user's own words. */
export const FILEABLE_INFERRED_KINDS: ReadonlySet<string> = new Set(['tested_change', 'tangent', 'correction'])
const WORK_END: WorkState[] = ['delivered', 'dropped']

function applyWork(item: LoopItem, r: LoopRecord): void {
  const st = WORK_STATE[r.kind]
  if (st) item.state = st
  if (r.owner) item.owner = r.owner
  if (r.role) item.role = r.role
  if (r.via) item.via = r.via
  if (r.thread && !item.thread) item.thread = r.thread
  if (r.kind === 'work_result') { item.result = r.result ?? r.text; item.resultAt = r.at }
  if (r.kind === 'work_surfaced' || r.kind === 'point_surfaced') { item.surfaced = (item.surfaced ?? 0) + 1; item.lastSurfacedAt = r.at }
}

/** Fold the ledger: the last record per item id wins. `prompt` and `session` lines are never items. */
export function foldLoops(records: LoopRecord[]): Map<string, LoopItem> {
  const items = new Map<string, LoopItem>()
  for (const r of records) {
    if (!r || !r.id) continue
    if (r.kind === 'filed') {
      const it = items.get(r.id)
      if (it) {
        if (r.url !== it.filedUrl) it.recapped = false
        it.filedUrl = r.url
        it.filedAt = r.at
        it.stale = false
      }
      continue
    }
    if (r.kind === 'judged') {
      const it = items.get(r.id)
      if (it) it.judged = true
      continue
    }
    if (r.kind === 'backlog_state') {
      const it = items.get(r.id)
      if (it) it.open = r.status === 'open' || r.status === 'in_progress'
      continue
    }
    if (r.kind === 'recapped') {
      const it = items.get(r.id)
      if (it) it.recapped = true
      continue
    }
    const opens = Object.hasOwn(OPENS, r.kind) ? OPENS[r.kind] : undefined
    if (!opens) continue
    const prev = items.get(r.id)
    // A finished row stays finished: a duplicate or late record (a SubagentStop that fires twice) never reopens it.
    if (prev?.state && WORK_END.includes(prev.state) && isWorkKind(r.kind)) continue
    const origin: LoopOrigin = r.origin ?? prev?.origin ?? 'tool'
    const item: LoopItem = prev ?? {
      id: r.id, kind: r.kind, text: '', source: 'inferred', origin, fg: false, at: r.at, open: true,
    }
    // A sectioned item (plan_file, tested_change, tangent) keeps its newest text until it is filed; a plan file's text is handled below.
    if (r.text && (!prev || !item.text || (SECTIONED_KINDS.has(r.kind) && !item.filedUrl))) item.text = r.text
    // A rewrite after filing is kept too (newest excerpt), and marks the issue out of date; the same content again does not.
    if (r.kind === 'plan_file' && r.text) {
      // An older record had no excerpt: the first one is not a rewrite.
      if (item.filedUrl && item.body !== undefined && (r.text !== item.text || r.body !== item.body)) item.stale = true
      item.text = r.text
      item.body = r.body
    }
    if (r.detail && !item.filedUrl) item.detail = r.detail
    if (r.snapshot && !item.filedUrl) item.snapshot = r.snapshot
    if (!prev) {
      // Only a user's own words can be explicit.
      item.source = r.source === 'explicit' && origin === 'user_mic' ? 'explicit' : 'inferred'
      item.fg = r.fg === true
      if (typeof r.turn === 'number') item.turn = r.turn
      if (r.projectId) item.projectId = r.projectId
    }
    // A plan file, tangent or correction the user closed (Backlog) or that was filed stays closed when it is rewritten.
    item.open = LOCAL_UNTIL_FILED_KINDS.has(r.kind) && prev ? prev.open : opens(r)
    if (isWorkKind(r.kind)) applyWork(item, r)
    else if (r.kind === 'point_surfaced') item.surfaced = (item.surfaced ?? 0) + 1
    items.set(r.id, item)
  }
  // A parked tangent (#612) is moot once no delegated work for its thread is in flight (told or dropped).
  const inFlight = new Set<string>()
  for (const w of items.values()) if (w.open && isWorkKind(w.kind) && w.thread) inFlight.add(loopIds.parked(w.thread))
  for (const item of items.values()) if (item.open && isParkedId(item.id) && !inFlight.has(item.id)) item.open = false
  return items
}

/** A parked-thread row (#612): local only, never filed, recapped or listed in the backlog (its `tangent:` copy files in public mode, #884). */
export const isParkedId = (id: string): boolean => id.startsWith('parked:')

/** Items still open and not yet filed. */
export function openLoops(records: LoopRecord[]): LoopItem[] {
  return [...foldLoops(records).values()].filter((i) => i.open && !i.filedUrl && !i.judged && !!i.text)
}

/** Open items this machine may file: written by the foreground voice session only. */
export function fileableLoops(records: LoopRecord[]): LoopItem[] {
  // A point inferred from a long turn stays local until a read-back exists (#461).
  // Delegated work is tracked for delivery here, never filed.
  // A parked row is a local reminder: its text is the user's own speech and its claim ("work in flight") expires.
  return openLoops(records).filter((i) => i.fg && i.kind !== 'point' && !isWorkKind(i.kind) && !isParkedId(i.id))
}

/** Plan files the foreground session rewrote after their issue was filed (#451): the flush updates those issues in place. */
export function planUpdates(records: LoopRecord[]): LoopItem[] {
  return [...foldLoops(records).values()].filter((i) => i.kind === 'plan_file' && i.open && i.stale && !!i.filedUrl && !i.judged && i.fg && !!i.body)
}

function isLoopRecord(o: any): o is LoopRecord {
  return !!o && typeof o === 'object' && o.v === 1 && typeof o.kind === 'string' && typeof o.at === 'string'
}

/** Serialize under MAX_LINE_BYTES, truncating the text when needed. */
export function serializeLoopRecord(rec: LoopRecord): string {
  let line = JSON.stringify(rec)
  if (Buffer.byteLength(line) <= MAX_LINE_BYTES || !rec.text) return line
  // The excerpt is the optional part: when it alone breaks the cap (multi-byte text), it goes before the text is cut.
  if (rec.body) { rec = { ...rec, body: undefined }; line = JSON.stringify(rec); if (Buffer.byteLength(line) <= MAX_LINE_BYTES) return line }
  let text = rec.text
  while (Buffer.byteLength(line) > MAX_LINE_BYTES && text.length > 0) {
    text = text.slice(0, Math.floor(text.length * 0.8))
    line = JSON.stringify({ ...rec, text, truncated: true })
  }
  return line
}

/** Ids for the item records (so status changes fold onto the same item). */
export const loopIds = {
  ask: (text: string) => `ask:${loopKey('ask', text)}`,
  point: (text: string) => `point:${loopKey('point', text)}`,
  todo: (content: string) => `todo:${loopKey('todo', content)}`,
  task: (taskId: string) => `task:${taskId}`,
  dispatch: (agentId: string) => `dispatch:${agentId}`,
  /** `work:<agentId>` for a sub-agent, `work:dispatch:<project>:<hash>` for a spoke. */
  work: (key: string) => `work:${key}`,
  question: (toolUseId: string) => `question:${toolUseId}`,
  permission: (requestId: string) => `perm:${requestId}`,
  slot: (text: string) => `slot:${loopKey('slot', text)}`,
  budget: (turn: number, at: string) => `budget:${turn}:${at}`,
  /** Keyed by file name, so a rewrite of the same file never opens a second issue. */
  plan: (fileName: string) => `plan:${loopKey('plan_file', fileName)}`,
  /** A parked tangent (#612): open only while a work row with this thread is in flight. */
  parked: (thread: string) => `parked:${loopKey('parked', thread)}`,
  openLoop: (text: string) => `open_loop:${loopKey('open_loop', text)}`,
  queued: (project: string, instruction: string) => `queued:${loopKey('queued', `${project} ${instruction}`)}`,
  /** Keyed by the parked thread, so parking it again updates one issue. */
  tangent: (thread: string) => `tangent:${loopKey('tangent', thread)}`,
  /** Keyed by the correction's own key, so every session that repeats it folds onto one issue. */
  correction: (key: string) => `correction:${key}`,
  /** Keyed by the experience sentence, so a retest of the same change updates one issue. */
  tested: (experience: string) => `tested:${loopKey('tested_change', experience)}`,
  steward: () => 'steward',
}

/** How much of a plan file's opening a private-repo issue carries (#451). */
export const MAX_PLAN_BODY = 1200

// spec.md is the fast brain's file; the lookahead keeps this pure helper from recording it even if a caller skips the write deny.
const PLAN_FILE_RE = /^(?!spec\.md$)(?:.*[-_.])?(plans?|specs?|findings?|decisions?|design)(?:[-_.].*)?\.md$/i

/**
 * The follow-through record for a plan, spec or findings file written to the session workspace (#451), or null for any
 * other file. The text is the file's title and first line (the flush redacts and clips it); the id is the file name, so
 * the issue is opened once. `spec.md` itself is managed elsewhere and never recorded.
 */
export function planFileRecord(filePath: string, content: unknown): LoopRecordInput | null {
  const name = String(filePath || '').split('/').pop() || ''
  if (!PLAN_FILE_RE.test(name) || typeof content !== 'string') return null
  const lines = content.slice(0, 4096).split('\n').map((l) => l.replace(/^\s*(#+|[-*>])\s*/, '').trim()).filter((l) => /[a-z0-9]/i.test(l))
  const title = lines[0]
  if (!title) return null
  const rest = lines[1]
  const body = clip(content.trim(), MAX_PLAN_BODY)
  return { kind: 'plan_file', id: loopIds.plan(name), body, text: clip(`Plan file ${name}: ${title}${rest ? ` — ${rest}` : ''}`, MAX_ITEM_CHARS), source: 'inferred', origin: 'tool' }
}

// Keeps the record, title included, under MAX_LINE_BYTES (one O_APPEND write) for most text.
const MAX_QUEUED_INSTRUCTION = 800

/**
 * The record for an instruction refused at slot capacity. `text` is a short title; `instruction` keeps enough
 * to start it later. The hub model wrote the instruction, so it is inferred; only text the user typed
 * themselves (`typed`) is explicit.
 */
export function queuedLoopRecord(instruction: string, project: string, opts: { typed?: boolean } = {}): LoopRecordInput {
  const full = clip(String(instruction || '').replace(/\s+/g, ' ').trim(), MAX_QUEUED_INSTRUCTION)
  const typed = opts.typed === true
  return {
    kind: 'queued', id: loopIds.queued(project, full), text: clip(`Queued for ${project}: ${full}`, MAX_ITEM_CHARS), instruction: full,
    source: typed ? 'explicit' : 'inferred', origin: typed ? 'user_mic' : 'tool',
  }
}

/**
 * Keep a refused instruction in the TARGET project's ledger (its session `sessionId` under `cwd`), so the flush
 * files it to that project's own repo and never to the hub's. Writes the ledger's `session` line when missing.
 */
export function appendQueuedLoop(sessionId: string, cwd: string, instruction: string, project: string, opts: { typed?: boolean } = {}): boolean {
  if (!readLoopRecords(sessionId, cwd).some((r) => r.kind === 'session' && r.cwd)) appendLoopRecord(sessionId, cwd, { kind: 'session', cwd, fg: true })
  return appendLoopRecord(sessionId, cwd, { ...queuedLoopRecord(instruction, project, opts), fg: true })
}

/**
 * The hub sent `instruction` to `project` (folder `cwd`): close a matching open queued item in any of that
 * project's ledgers with `started` (same id as queuedLoopRecord). Returns whether one matched.
 */
export function markQueuedStarted(cwd: string, project: string, instruction: string): boolean {
  const id = queuedLoopRecord(instruction, project).id!
  let hit = false
  for (const l of projectLedgers(cwd)) {
    if (foldLoops(readLoopRecordsAt(l.path)).get(id)?.open && appendLoopRecord(l.sessionId, cwd, { kind: 'started', id })) hit = true
  }
  return hit
}

/** What the assistant said aloud, with when (a short ring kept in memory by ClaudeLLM). */
export interface SpokenLine { at: number; text: string }
/** A result the reply already covers when this share (and at least 3 terms, 2 shared) of its key terms was said (borderline counts: no notice). */
const REDUNDANT_OVERLAP = 0.4
const REDUNDANT_MIN_TERMS = 3
const MOVED_ON_AFTER_MS = 5 * 60 * 1000

/**
 * Why a result should not be told, or null. `already told`: one reply that began after the result covers it
 * (result of at least 3 key terms, 2+ shared and 40%, and the reply shares a term with the row's role or task text).
 * `moved on`: only for a row the user was already offered once, the user spoke again after the offer, nothing after shares a
 * key term, and the result is over 5 minutes old; a result that never reached the user stays pending (it ages out by
 * the 20-minute window and the TTL). No text-based supersession: Task labels such as "Run tests" repeat across
 * unrelated work, so a newer result must never close an older one. The overlap test stays local rather than reusing
 * `addressedPoints` (points.ts): its "two long words" path would close short results on an unrelated reply.
 * The speech ring also holds replies the user may not have heard (a suppressed meeting reply, a barge-in); a
 * known limit, the call site cannot tell. Unsure means skip: an unneeded notice costs more.
 */
function isStaleOrRedundant(row: LoopItem, ctx: { records: LoopRecord[]; now: number; spoken?: SpokenLine[] }): 'stale' | 'redundant' | null {
  const rAt = Date.parse(row.resultAt ?? '')
  if (!row.result || !Number.isFinite(rAt)) return null
  const rt = terms(row.result)
  if (!rt.size) return null
  const after = (ctx.spoken ?? []).filter((s) => s.at >= rAt)
  const task = terms(`${row.role ?? ''} ${row.text}`)
  // One reply must cover it: terms pooled over several replies on the same topic would close a result nobody told.
  for (const s of rt.size >= REDUNDANT_MIN_TERMS ? after : []) {
    const said = terms(s.text)
    let hit = 0
    for (const t of rt) if (said.has(t)) hit++
    if (hit >= 2 && hit / rt.size >= REDUNDANT_OVERLAP && [...task].some((t) => said.has(t))) return 'redundant'
  }
  // Moved on: the user's own turn after the offer (a turn while the row waited for the throttle is not one).
  const offeredAt = Date.parse(row.lastSurfacedAt ?? '')
  const prompts = ctx.records.filter((r) => r.kind === 'prompt' && r.origin === 'user_mic' && Date.parse(r.at) > offeredAt)
  if ((row.surfaced ?? 0) >= 1 && prompts.length && ctx.now - rAt > MOVED_ON_AFTER_MS) {
    const later = terms([...prompts.map((r) => r.text ?? ''), ...after.map((s) => s.text)].join(' '))
    if (![...rt].some((t) => later.has(t))) return 'stale'
  }
  return null
}

const PARK_MIN_TERMS = 3

/** A turn with enough key terms to name a thread: a one-word "yes" or "ok" never replaces the thread. */
export const namesThread = (userText: string): boolean => terms(userText).size >= PARK_MIN_TERMS

/**
 * Threads to park (#612): the user's thread for each delegation still open (running, or a result nobody has told)
 * when a turn of `userText` shares no key term with it. A short turn ("yes", "ok") never parks. Pure; the caller
 * records each as an `open_loop` (one row per thread text), a local row that follow-through never files.
 */
export function parkableThreads(records: LoopRecord[], userText: string, max = 2): string[] {
  if (!namesThread(userText)) return []
  const now = terms(userText)
  const out: string[] = []
  const folded = foldLoops(records)
  for (const i of folded.values()) {
    if (!(i.fg && i.open && i.thread && (i.state === 'opened' || i.state === 'result_ready'))) continue
    const th = terms(`${i.thread} ${i.text}`)
    if ([...now].some((t) => th.has(t)) || out.includes(i.thread) || folded.get(loopIds.parked(i.thread))?.open) continue
    out.push(i.thread)
    if (out.length >= max) break
  }
  return out
}

/** Open undelivered results to close as dropped, never told: `{id, reason}`. Same window and start cut as pendingDeliveries. */
export function staleWork(records: LoopRecord[], now: number, opts: { sinceMs?: number; spoken?: SpokenLine[] } = {}): Array<{ id: string; reason: 'stale' | 'redundant' }> {
  const items = [...foldLoops(records).values()]
  const out: Array<{ id: string; reason: 'stale' | 'redundant' }> = []
  for (const i of items) {
    if (!(i.fg && i.open && i.state === 'result_ready' && i.resultAt)) continue
    const at = Date.parse(i.resultAt)
    if (opts.sinceMs !== undefined && at < opts.sinceMs) continue
    if (now - at > WORK_SURFACE_WINDOW_MS) continue
    const reason = isStaleOrRedundant(i, { records, now, spoken: opts.spoken })
    if (reason) out.push({ id: i.id, reason })
  }
  return out
}

/** Work opened by an earlier agent process (before `sinceMs`) that never returned a result: its worker died with the restart. Not past the TTL (expiredWork drops those). Oldest first, bounded. */
export function interruptedWork(records: LoopRecord[], now: number, sinceMs: number, max = 3): LoopItem[] {
  const expired = new Set(expiredWork(records, now))
  return [...foldLoops(records).values()]
    .filter((i) => i.fg && i.open && i.state === 'opened' && Date.parse(i.at) < sinceMs && !expired.has(i.id))
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, max)
}

/** Work rows whose result exists but was never delivered, oldest first, bounded: what to surface at the next idle moment. */
export function pendingDeliveries(records: LoopRecord[], now: number, opts: { max?: number; ttlMs?: number; sinceMs?: number; spoken?: SpokenLine[] } = {}): LoopItem[] {
  const ttl = opts.ttlMs ?? WORK_TTL_MS
  const dead = new Set(staleWork(records, now, opts).map((d) => d.id))
  return [...foldLoops(records).values()]
    .filter((i) => !dead.has(i.id))
    .filter((i) => i.fg && i.open && i.state === 'result_ready' && !!i.result && !!i.resultAt)
    .filter((i) => {
      const age = now - Date.parse(i.resultAt!)
      if (!(age >= WORK_SETTLE_MS) || age > Math.min(ttl, WORK_SURFACE_WINDOW_MS)) return false
      if (opts.sinceMs !== undefined && Date.parse(i.resultAt!) < opts.sinceMs) return false
      if ((i.surfaced ?? 0) >= WORK_SURFACE_MAX) return false
      return !i.lastSurfacedAt || now - Date.parse(i.lastSurfacedAt) >= WORK_SURFACE_GAP_MS
    })
    .sort((a, b) => a.resultAt!.localeCompare(b.resultAt!))
    .slice(0, opts.max ?? 1)
}

/** A point of a long turn is brought back only while it is this fresh, and only once it is this old (the reply to the turn gets first go). */
const POINT_SURFACE_WINDOW_MS = 20 * 60 * 1000
const POINT_SETTLE_MS = 20 * 1000

/** Points of a long turn (#455) the reply never covered, oldest first, to bring back once at the next pause. Local rows: never filed here. */
export function pendingPoints(records: LoopRecord[], now: number, opts: { max?: number; sinceMs?: number } = {}): LoopItem[] {
  return [...foldLoops(records).values()]
    .filter((i) => i.kind === 'point' && i.fg && i.open && !i.judged && !i.filedUrl && !!i.text && !(i.surfaced ?? 0))
    .filter((i) => {
      const t = Date.parse(i.at)
      return now - t >= POINT_SETTLE_MS && now - t <= POINT_SURFACE_WINDOW_MS && (opts.sinceMs === undefined || t >= opts.sinceMs)
    })
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, opts.max ?? 3)
}

/** True while a new notice would break the limit: one per 5 minutes, three per hour, per process and per session (this session's `work_surfaced` records plus `extraAt`, the times this process sent). */
export function noticeThrottled(records: LoopRecord[], now: number, extraAt: number[] = [], limits: { gapMs?: number; perHour?: number } = {}): boolean {
  const at = [...records.filter((r) => r.kind === 'work_surfaced' || (r.kind === 'work_dropped' && r.reason === 'interrupted')).map((r) => Date.parse(r.at)), ...extraAt].filter((t) => t <= now)
  if (at.some((t) => now - t < (limits.gapMs ?? WORK_NOTICE_GAP_MS))) return true
  return at.filter((t) => now - t < 3_600_000).length >= (limits.perHour ?? WORK_NOTICE_PER_HOUR)
}

/** Ids of open work rows past the TTL (from the result, else from opening), to close with `work_dropped`. */
export function expiredWork(records: LoopRecord[], now: number, ttlMs = WORK_TTL_MS): string[] {
  return [...foldLoops(records).values()]
    .filter((i) => i.open && !!i.state && now - Date.parse(i.resultAt ?? i.at) > ttlMs)
    .map((i) => i.id)
}

// ── IO ──────────────────────────────────────────────────────────────────────

const projectOsbDir = (cwd: string): string => dirname(dirname(getLoopsPath('_', cwd)))

/** The session ledgers that exist under one project's `osb` folder. */
function ledgersIn(osbDir: string): Array<{ sessionId: string; path: string }> {
  let sessions: string[] = []
  try { sessions = readdirSync(osbDir) } catch { return [] }
  return sessions.map((sessionId) => ({ sessionId, path: join(osbDir, sessionId, LOOPS_FILE) })).filter((l) => existsSync(l.path))
}

/** The session ledgers of one project folder. */
export function projectLedgers(cwd: string): Array<{ sessionId: string; path: string }> {
  return ledgersIn(projectOsbDir(cwd))
}

export function getLoopsPath(sessionId: string, workingDir: string): string {
  return getSidecarPath(sessionId, workingDir, LOOPS_FILE)
}

/** Append one record. Never throws: a ledger failure must not break a hook. */
export function appendLoopRecord(sessionId: string, workingDir: string, input: LoopRecordInput): boolean {
  try {
    if (!sessionId || !workingDir) return false
    const { at, ...rest } = input
    const rec: LoopRecord = { v: 1, at: at || new Date().toISOString(), ...rest, projectId: rest.projectId || projectIdFor(workingDir) }
    appendJsonlLine(getLoopsPath(sessionId, workingDir), serializeLoopRecord(rec))
    return true
  } catch {
    return false
  }
}

export function readLoopRecordsAt(path: string): LoopRecord[] {
  return readJsonlLines(path).filter(isLoopRecord)
}

export function readLoopRecords(sessionId: string, workingDir: string): LoopRecord[] {
  return readLoopRecordsAt(getLoopsPath(sessionId, workingDir))
}

/** `owner/name` of the working repo's github.com origin, else undefined. */
export function repoFromCwd(cwd: string): string | undefined {
  const base = cwd ? githubIssueBase(cwd) : undefined
  const m = base?.match(/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/?$/)
  return m ? `${m[1]}/${m[2]}` : undefined
}

/** Every session ledger on this machine: `{sessionId, path, cwd}` (cwd from its `session` line). */
export function listLedgers(): Array<{ sessionId: string; path: string; cwd?: string }> {
  const out: Array<{ sessionId: string; path: string; cwd?: string }> = []
  const root = join(claudeDir(), 'projects')
  let projects: string[] = []
  try { projects = readdirSync(root) } catch { return out }
  for (const proj of projects) {
    for (const { sessionId, path } of ledgersIn(join(root, proj, 'osb'))) {
      const cwd = readLoopRecordsAt(path).find((r) => r.kind === 'session' && typeof r.cwd === 'string')?.cwd
      out.push({ sessionId, path, ...(cwd ? { cwd } : {}) })
    }
  }
  return out
}

// ── Recap (tier b): at most RECAP_MAX lines, each item once ─────────────────

/** Unfiled open items come back in this order: refused-at-capacity work, unanswered questions, the rest, then inferred points. */
const UNFILED_RANK: Partial<Record<LoopKind, number>> = { queued: 0, question: 1, point: 3, work_opened: 3, work_result: 3, work_surfaced: 3 }

/** `filed` marks an item the ledger says was filed; `url` is set only when it points into this project's own repo. */
export interface RecapItem { text: string; url?: string; filed?: true }

/**
 * Not-yet-recapped foreground items across this project's sessions, at most `max` in all: filed ones first (newest
 * first), then the still-open unfiled ones (queued, questions, other loops; newest first within a rank).
 * `skipSession` is the live session: what it just recorded is not "earlier". Appends `recapped` for each
 * item returned, so each is recapped once. Ledger text is untrusted: the caller quotes it as data.
 */
export function takeLoopsRecap(workingDir: string, max = RECAP_MAX, skipSession?: string): RecapItem[] {
  const osbDir = projectOsbDir(workingDir)
  if (!acquireLock(osbDir, Date.now(), RECAP_LOCK, LOOPS_LOCK_TTL_MS)) return []
  try {
    const filed: Array<{ sessionId: string; item: LoopItem }> = []
    const unfiled: Array<{ sessionId: string; item: LoopItem }> = []
    for (const { sessionId, path } of ledgersIn(osbDir)) {
      const folded = foldLoops(readLoopRecordsAt(path))
      for (const item of folded.values()) {
        // A parked tangent (#612) is open only while its work row is, and that row is recapped (or told) itself.
        if (isParkedId(item.id)) continue
        // One line per delegation: an open dispatch:<id> row ("Unfinished … run", "cut off") already says its work:<id>.
        if (item.id.startsWith('work:') && folded.get(loopIds.dispatch(item.id.slice(5)))?.open) continue
        // Foreground items only, as for filing: a background slot keeps its ledger local.
        if (item.recapped || !item.fg) continue
        if (!item.text) continue
        // Work rows: only with the ledger on, and only while fresh (an old row is never recapped).
        if (item.state && (!workLedgerEnabled() || Date.now() - Date.parse(item.resultAt ?? item.at) > WORK_SURFACE_WINDOW_MS)) continue
        // Filing happens after a session ends, so the live session still hears of its own filed items.
        if (item.filedUrl) filed.push({ sessionId, item })
        // An unfiled plan file (incognito never files it) is no pending work to recap.
        else if (item.open && sessionId !== skipSession && !SECTIONED_KINDS.has(item.kind)) unfiled.push({ sessionId, item })
      }
    }
    // Equal timestamps fall back to the id so the order does not depend on directory listing order.
    filed.sort((a, b) => (b.item.filedAt ?? '').localeCompare(a.item.filedAt ?? '') || a.item.id.localeCompare(b.item.id))
    const rank = (k: LoopKind) => UNFILED_RANK[k] ?? 2
    unfiled.sort((a, b) => rank(a.item.kind) - rank(b.item.kind) || b.item.at.localeCompare(a.item.at) || a.item.id.localeCompare(b.item.id))
    // A filed backlog keeps one line for the most urgent unfiled item, unless that is only an inferred point or work row (rank 3).
    const reserve = unfiled.length > 0 && rank(unfiled[0].item.kind) < 3
    const picked = [...filed.slice(0, reserve ? max - 1 : max), ...unfiled].slice(0, max)
    for (const p of picked) appendLoopRecord(p.sessionId, workingDir, { kind: 'recapped', id: p.item.id })
    const repo = picked.some((p) => p.item.filedUrl) ? repoFromCwd(workingDir)?.toLowerCase() : undefined
    const own = (u: string) => !!repo && new RegExp(`^https://github\\.com/${repo.replace(/[.]/g, '\\.')}/issues/\\d+$`, 'i').test(u)
    return picked.map((p) => p.item.filedUrl
      ? { text: p.item.text, filed: true as const, ...(own(p.item.filedUrl) ? { url: p.item.filedUrl } : {}) }
      : { text: p.item.text })
  } catch {
    return []
  } finally {
    releaseLock(osbDir, RECAP_LOCK)
  }
}
