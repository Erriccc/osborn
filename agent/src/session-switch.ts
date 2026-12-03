/**
 * Session-switch decision (#74) — pure, no I/O.
 *
 * Decides which Claude session the NEXT user message runs in, given what the
 * persistent query is running now, any armed/pending switch, and whether a turn
 * is in flight. Also says what happens to the session being left.
 *
 * Why this exists: a switch used to only ARM a resume target
 * (setResumeSessionId). While a persistent query was live, pushMessage's fast
 * path kept pushing into it, so the next turn ran in the OLD session and init
 * then reported session_resume_failed {requested: new, actual: old}. Any caller
 * that is about to push a message (or that handles an explicit switch request)
 * asks this function first; 'switch' means the live query must be rebuilt on
 * `runIn` before the message is delivered.
 *
 * Owner decision (2026-11-10): the session being left KEEPS WORKING in the
 * background until its current turn finishes — it is never aborted. So a busy
 * session is never 'close'd here; it is 'background'.
 */

import { dirname, isAbsolute } from 'node:path'
import { projectPathToSlug } from './session-access.js'
import { envFlagOn } from './env-keys.js'

export interface SessionSwitchState {
  /** Session id the live query reported via SDK init (null until the first init). */
  liveSessionId: string | null
  /** The `resume` id the live query was spawned with (null = started fresh / no query). */
  queryResumeTarget: string | null
  /** The currently armed resume target (setResumeSessionId / opts.resumeSessionId). */
  resumeTarget: string | null
  /** Explicit switch request (switch_session / Rooms click). Wins over resumeTarget. */
  requestedTarget?: string | null
  /** A persistent query (subprocess) is alive. */
  hasLiveQuery: boolean
  /** A turn (or work it started) is still running in the live query. */
  turnInFlight: boolean
}

export type SessionSwitchAction =
  /** Deliver into the live query — it is already running `runIn`. */
  | 'push'
  /** No live query: the next message cold-starts (resuming `runIn`, or new when null). */
  | 'cold-start'
  /** The live query runs a different session: rebuild it on `runIn` first. */
  | 'switch'

export type LeftSessionFate =
  /** Nothing is being left. */
  | 'none'
  /** The left session is idle — closing its subprocess loses nothing. */
  | 'close'
  /** The left session has work in flight — keep it running in the background. */
  | 'background'

export interface SessionSwitchDecision {
  action: SessionSwitchAction
  /** Session the next message runs in (null = a brand-new session). */
  runIn: string | null
  leave: LeftSessionFate
}

const norm = (v: string | null | undefined): string | null => (typeof v === 'string' && v.length > 0 ? v : null)

export function decideNextSession(state: SessionSwitchState): SessionSwitchDecision {
  const liveId = norm(state.liveSessionId)
  const spawnedFor = norm(state.queryResumeTarget)
  const armed = norm(state.resumeTarget)
  const requested = norm(state.requestedTarget)

  if (!state.hasLiveQuery) {
    return { action: 'cold-start', runIn: requested ?? armed ?? liveId, leave: 'none' }
  }

  // What the live query is actually running. Before its first init the id is
  // unknown, but a query spawned with `resume: X` is running X.
  const running = liveId ?? spawnedFor

  // An armed target counts as a pending switch only if this query was not
  // already spawned for it. If it was (and init reported a different id), the
  // resume was attempted and the SDK fell back — rebuilding again on every turn
  // would loop, so that case stays on the live query.
  const pending = armed && armed !== spawnedFor && armed !== running ? armed : null
  const target = requested ?? pending

  if (!target || target === running) {
    return { action: 'push', runIn: running, leave: 'none' }
  }

  return { action: 'switch', runIn: target, leave: state.turnInFlight ? 'background' : 'close' }
}

// ── Executor plan (S3): what to DO with a decision, given live context ────────
//
// With demote (canDemote, #832) a busy session being left moves to a background
// slot and keeps working; with no free seat the switch waits for idle
// (deferred) unless forced. Without demote: FINISH-THEN-SWITCH. A switch requested while
// the current session is busy is deferred until it goes idle (its turn finishes
// normally), unless the user forces it ("Switch now": the old session's work stops).
// A pending permission is never queued silently: the user answers it or forces.

/**
 * Whether a busy session being left may be demoted to a background slot (#832):
 * off unless OSBORN_DEMOTE_ON_LEAVE is on/1/true (not yet run against a real SDK subprocess), and only when the live
 * brain can hand its subprocess over (a PipelineDirectLLM wrapper, `swappable`)
 * and the left session has an id to key the slot by.
 */
export function canDemote(opts: {
  env?: Record<string, string | undefined>
  swappable: boolean
  leftSessionId: string | null | undefined
}): boolean {
  return envFlagOn((opts.env ?? process.env).OSBORN_DEMOTE_ON_LEAVE) && opts.swappable && !!opts.leftSessionId
}

export interface SwitchPlanContext {
  /** A permission prompt is waiting on the user in the current session. */
  permissionPending: boolean
  /** A Recall meeting bot is live (its transcript feeds the current session). */
  meetingActive: boolean
  /** The target already runs as a background slot: none / idle / busy, or 'demoted' (this agent's own
   *  session left running by a demote, #832: its live subprocess moves back to the foreground). */
  targetSlot: 'none' | 'idle' | 'busy' | 'demoted'
  /** User chose "Switch now". */
  force: boolean
  /** Phase 2: a busy session can be demoted to the background instead of closed (canDemote). */
  demoteSupported: boolean
  /** The seat for the session being left (SlotRegistry.admit with leaving). Absent or null = a seat is free. */
  demoteSeat?: { ok: boolean } | null
}

export type SwitchPlanKind = 'noop' | 'execute' | 'defer' | 'reject'
export type SwitchPlanReason =
  | 'already_live'
  | 'meeting_active'
  | 'target_busy_in_background'
  | 'needs_you'
  | 'busy'
  | 'forced'
  | 'idle'
  | 'no_live_query'
  | 'demote'

export interface SwitchPlan {
  kind: SwitchPlanKind
  reason: SwitchPlanReason
  /** What happens to the session being left when this executes. */
  leave: LeftSessionFate
  /** The target runs as an idle background slot: stop it before resuming it. */
  stopSlotFirst: boolean
  /** The target is a demoted slot: move its live subprocess back to the foreground (no cold start). */
  reattach: boolean
}

export function planSwitch(decision: SessionSwitchDecision, ctx: SwitchPlanContext): SwitchPlan {
  // A demoted slot is this agent's own live session: moving it back is one process, busy or idle.
  const reattach = ctx.targetSlot === 'demoted'
  const stopSlotFirst = ctx.targetSlot === 'idle'
  const plan = (kind: SwitchPlanKind, reason: SwitchPlanReason, leave: LeftSessionFate = 'none'): SwitchPlan =>
    ({ kind, reason, leave, stopSlotFirst: kind === 'execute' && stopSlotFirst, reattach: kind === 'execute' && reattach })

  if (decision.action === 'push') return plan('noop', 'already_live')
  // The meeting transcript and the meeting brain belong to the current session.
  if (ctx.meetingActive) return plan('reject', 'meeting_active')
  // Never run a second process on a JSONL a busy background slot is writing.
  if (ctx.targetSlot === 'busy') return plan('reject', 'target_busy_in_background')

  if (decision.action === 'cold-start') return plan('execute', 'no_live_query')

  if (decision.leave === 'background') {
    if (ctx.demoteSupported) {
      // A waiting approval is answered first; "Switch now" moves it with the session (held there).
      if (ctx.permissionPending && !ctx.force) return plan('reject', 'needs_you')
      if (ctx.demoteSeat?.ok !== false) return plan('execute', 'demote', 'background')
      if (ctx.force) return plan('execute', 'forced', 'close')
      return plan('defer', 'busy')
    }
    if (ctx.force) return plan('execute', 'forced', 'close')
    if (ctx.permissionPending) return plan('reject', 'needs_you')
    return plan('defer', 'busy')
  }
  return plan('execute', 'idle', decision.leave)
}

// ── Executor helpers (S4 / S7), pure ─────────────────────────────────────────

export interface SessionCwdDeps {
  /** sessionExists(id, projectPath) from config.ts. */
  exists: (sessionId: string, cwd: string) => boolean
  /** Find ONE session's project dir (scanSlugCwd), or null. */
  lookupCwd: (sessionId: string) => Promise<string | null | undefined>
  /** extractCwd of the session's JSONL under `cwd`'s slug: the cwd it records. */
  recordedCwd?: (sessionId: string, cwd: string) => Promise<string | null | undefined>
  /** existsSync: a colliding candidate only loses to a recorded dir that exists. */
  dirExists?: (path: string) => boolean
}

/**
 * The project directory a session's JSONL resolves under (what `--resume`
 * needs as cwd): the client's hint if the session really lives there, else
 * the current dir, else a one-session scan of the project slugs.
 * null = the session does not exist ("Session not found"). A candidate is
 * only returned after `exists()` confirms it.
 */
export async function resolveSessionCwd(
  sessionId: string,
  hint: string | null | undefined,
  currentDir: string | null | undefined,
  deps: SessionCwdDeps,
): Promise<string | null> {
  if (!sessionId) return null
  for (const c of [hint, currentDir]) {
    if (!c || !deps.exists(sessionId, c)) continue
    let rec: string | null | undefined = null
    try { rec = await deps.recordedCwd?.(sessionId, c) } catch { rec = null }
    const collides = !!rec && rec !== c && projectPathToSlug(rec) === projectPathToSlug(c)
    if (!collides || !deps.dirExists?.(rec!)) return c
    break
  }
  let c: string | null | undefined = null
  try { c = await deps.lookupCwd(sessionId) } catch { c = null }
  return c && deps.exists(sessionId, c) ? c : null
}

/**
 * chatCtx rebuild on switch (4.13): keep the agent's non-conversation items
 * (instructions, system/developer notes, non-message items) and drop the old
 * session's user/assistant turns so the fast brain and noise gate stop
 * reasoning over the session that was left.
 */
export function keepNonConversationItems<T extends { type?: string; role?: string }>(items: T[] | null | undefined): T[] {
  return (items ?? []).filter((it) => it?.type !== 'message' || (it.role !== 'user' && it.role !== 'assistant'))
}

/**
 * Session to resume when the voice session auto-recovers (D7): the live id,
 * else the session the user switched to (B may not have had its first turn,
 * so it has no live id yet), else the connect-time id.
 */
export function recoverySessionId(ids: {
  liveSessionId: string | null | undefined
  switchedTo: string | null | undefined
  connectTime: string | null | undefined
}): string | undefined {
  return ids.liveSessionId || ids.switchedTo || ids.connectTime || undefined
}

/** Keep-warm key: the init id, else the id the live query was spawned for. */
export function warmParkKey(llm: { sessionId?: string | null; spawnedResumeId?: string | null } | null | undefined): string | null {
  return llm?.sessionId || llm?.spawnedResumeId || null
}

/**
 * Directory /session-messages reads a session's store from (S8): the
 * requested workingDirectory only when the session really lives there,
 * otherwise the agent's boot dir (today's behaviour). Never trusts the param.
 */
export function sessionMessagesDir(
  sessionId: string,
  requested: string | null | undefined,
  bootDir: string,
  exists: (sessionId: string, cwd: string) => boolean,
): string {
  if (requested && sessionId) {
    try { if (exists(sessionId, requested)) return requested } catch { /* fall through */ }
  }
  return bootDir
}

// ── Review minors ────────────────────────────────────────────────────────────

/**
 * Single-flight guard for performSessionSwitch. Only the critical section
 * (teardown + arm + session_switched) holds the guard; `after` (the spoken
 * acknowledgment) runs fire-and-forget once it is released, so a say() that
 * never resolves can't wedge every later switch. A request that arrives while
 * the guard is held returns { ran: false } — the caller must reply so the UI
 * never hangs.
 */
export function createSwitchGuard() {
  let busy = false
  return {
    get busy() { return busy },
    async run<T>(critical: () => Promise<T>, after?: (result: T) => unknown): Promise<{ ran: true; result: T } | { ran: false }> {
      if (busy) return { ran: false }
      busy = true
      let result: T
      try { result = await critical() } finally { busy = false }
      if (after) {
        try { void Promise.resolve(after(result)).catch(() => {}) } catch { /* sync throw */ }
      }
      return { ran: true, result }
    },
  }
}

/**
 * Find a session's project dir by scanning ~/.claude/projects/<slug>/<id>.jsonl
 * (slugs sorted, `-subagents` skipped like the session list). The cwd the JSONL
 * records wins when it encodes to the slug it sits in: the slug decode is lossy
 * (`/w/my-app` decodes to `/w/my/app`), so a decoded path that disagrees with
 * it is another project (#181). The decode is only used when the recorded cwd
 * belongs elsewhere (an imported session) or is missing. Only paths that EXIST
 * are returned — the switch executor never creates directories for them.
 */
export async function scanSlugCwd(
  sessionId: string,
  projectsDir: string,
  fsx: {
    readdir: (dir: string) => string[]
    exists: (path: string) => boolean
    /** slugToPath(slug) from config.ts: the lossy reverse, '' when it misses. */
    decodeSlug: (slug: string) => string
    /** extractCwd(filePath) from config.ts: the cwd the JSONL itself records. */
    readCwd: (filePath: string) => Promise<string | null | undefined>
  },
): Promise<string | null> {
  if (!sessionId || !fsx.exists(projectsDir)) return null
  let slugs: string[] = []
  try { slugs = fsx.readdir(projectsDir) } catch { return null }
  let decoded: string | null = null
  for (const slug of slugs.filter((s) => !s.endsWith('-subagents')).sort()) {
    const filePath = `${projectsDir}/${slug}/${sessionId}.jsonl`
    if (!fsx.exists(filePath)) continue
    let recorded: string | null | undefined = null
    try { recorded = await fsx.readCwd(filePath) } catch { recorded = null }
    if (recorded && projectPathToSlug(recorded) === slug) {
      if (fsx.exists(recorded)) return recorded
      continue
    }
    const guess = fsx.decodeSlug(slug)
    if (!decoded && guess && guess !== '/') decoded = guess
  }
  return decoded
}

/**
 * Connect-time working dir (#183): the resolved session dir, else the client's
 * hint when it exists, else the default. A missing hint is created only for a
 * NEW chat (no session id, e.g. "New project") and only when it is a plausible
 * path on this machine: absolute, no `.`/`..` segments, parent already there.
 * A hint for a session that did not resolve is stale (a shared link, another
 * machine, a deleted project) and is never created.
 */
export function connectWorkingDir(
  resolved: string | null | undefined,
  hint: string | null | undefined,
  sessionId: string | null | undefined,
  fallback: string,
  dirExists: (path: string) => boolean,
): { dir: string; create: boolean } {
  if (resolved && dirExists(resolved)) return { dir: resolved, create: false }
  if (hint && dirExists(hint)) return { dir: hint, create: false }
  const plausible = !!hint && isAbsolute(hint) && !hint.includes('\0')
    && !hint.split('/').some((seg) => seg === '.' || seg === '..')
    && dirExists(dirname(hint))
  if (hint && !sessionId && plausible) return { dir: hint, create: true }
  return { dir: fallback, create: false }
}
