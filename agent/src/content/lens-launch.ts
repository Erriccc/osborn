/**
 * lens-launch.ts — HOOK-SIDE launcher for the compaction content lens.
 *
 * Called from the PostCompact hook. It only: takes the per-project lock, writes
 * a tiny 0600 temp JSON payload (session id + transcript_path + cwd — nothing
 * else), and spawns a DETACHED Node process running compaction-lens-worker.
 * No awaits, no heavy imports (node: builtins only), never throws.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { envFlagUnlessOff } from '../env-keys.js'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { hasContentModelKey } from './content-llm.js'
import { LOCK_FILE, LOCK_TTL_MS, LOG_FILE, acquireLock, claudeDir, findTranscriptBySessionId, libraryHomeDir, readLastSession, readSweepStatus, releaseLock, resolveProjectDir, slugDir, sweepCoolingDown, writeLiveSessions, writeSweepStatus, type SweepError } from './lens-paths.js'

export interface LensLaunchPayload {
  sessionId: string
  transcriptPath?: string
  cwd?: string
  /** Session-end runs: Library + content steps only, not the profile lens (step 1). */
  skipLens?: boolean
  /** Run the machine-wide catch-up sweep after the steps (session end), skipping these live sessions. */
  sweep?: SweepRequest
}

export interface SweepRequest {
  /** Session ids that are live right now: never swept. */
  exclude: string[]
  trigger: string
}

export type LensLaunchResult =
  | { status: 'disabled' }
  | { status: 'cooldown' }
  | { status: 'no-key' }
  | { status: 'locked'; projectDir: string }
  | { status: 'unlockable'; projectDir: string | null }
  | { status: 'no-worker' }
  | { status: 'spawned'; pid?: number; projectDir: string | null; worker: string }
  | { status: 'error'; error: string }

/** ON by default; kill switch: OSBORN_CONTENT_LENS=0 | off | false | no. */
export function isContentLensEnabled(): boolean {
  return envFlagUnlessOff(process.env.OSBORN_CONTENT_LENS)
}

/**
 * Worker entry + node args. From dist → dist/content/compaction-lens-worker.js.
 * From a tsx/src dev run → the .ts sibling, loaded through tsx's ESM hook.
 */
export function resolveWorkerCommand(name = 'compaction-lens-worker'): { args: string[]; worker: string } | null {
  const here = dirname(fileURLToPath(import.meta.url))
  const js = join(here, `${name}.js`)
  if (existsSync(js)) return { args: [js], worker: js }
  const ts = join(here, `${name}.ts`)
  if (existsSync(ts)) {
    try {
      const tsxEsm = createRequire(import.meta.url).resolve('tsx/esm')
      return { args: ['--import', pathToFileURL(tsxEsm).href, ts], worker: ts }
    } catch {
      return null
    }
  }
  return null
}

let warnedSpawn = false

/** The worker command, or why no worker can run (switched off, no model key, no worker file). */
function workerOrSkip(): { args: string[]; worker: string } | Extract<LensLaunchResult, { status: 'disabled' | 'no-key' | 'no-worker' }> {
  if (!isContentLensEnabled()) return { status: 'disabled' }
  // Without an OpenRouter or z.ai key the worker can do nothing.
  if (!hasContentModelKey()) return { status: 'no-key' }
  return resolveWorkerCommand() ?? { status: 'no-worker' }
}

/**
 * Spawn the detached worker on `argFile`. Its stderr goes to <logDir>/content-lens.log, so a
 * crash before the worker's own logging (bad import, OOM) is not lost.
 */
function spawnWorker(cmd: { args: string[] }, argFile: string, logDir: string | null, onError: (err: Error) => void): number | undefined {
  const child = spawnDetached([...cmd.args, argFile], logDir ? join(logDir, LOG_FILE) : null)
  child.on('error', onError)
  child.unref()
  return child.pid
}

/** Spawn `node <args>` detached, stderr appended to `logFile` (stdout ignored). */
function spawnDetached(args: string[], logFile: string | null): ChildProcess {
  let fd: number | null = null
  try {
    if (logFile) fd = openSync(logFile, 'a', 0o600)
  } catch {
    fd = null
  }
  try {
    return spawn(process.execPath, args, {
      detached: true,
      stdio: ['ignore', 'ignore', fd ?? 'ignore'],
      env: { ...process.env },
    })
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
    }
  }
}

function writeArgFile(payload: Record<string, unknown>): string {
  const argFile = join(tmpdir(), `osborn-lens-${process.pid}-${randomBytes(6).toString('hex')}.json`)
  writeFileSync(argFile, JSON.stringify(payload), { mode: 0o600, flag: 'wx' })
  return argFile
}

/** Fire-and-forget. Returns synchronously; the worker is never awaited. */
export function launchCompactionLens(payload: LensLaunchPayload): LensLaunchResult {
  let projectDir: string | null = null
  let lockHeld = false
  try {
    const cmd = workerOrSkip()
    if ('status' in cmd) return cmd

    // The session's own transcript decides the project (session-end launches pass none): a cwd
    // that slugs to another project would lock the wrong one and let two workers race (#272).
    const transcriptPath =
      payload.transcriptPath ?? findTranscriptBySessionId(payload.sessionId, payload.cwd ? slugDir(payload.cwd) : null) ?? undefined
    projectDir = resolveProjectDir(transcriptPath, payload.cwd)
    if (!projectDir) return { status: 'unlockable', projectDir: null }
    // mkdir then lock; if the dir can't be created or locked, skip the launch entirely
    // (an unlocked worker could race another one on the profile / high-water mark).
    try {
      mkdirSync(projectDir, { recursive: true })
    } catch {
      return { status: 'unlockable', projectDir }
    }
    if (!acquireLock(projectDir)) {
      return existsSync(join(projectDir, LOCK_FILE)) ? { status: 'locked', projectDir } : { status: 'unlockable', projectDir }
    }
    lockHeld = true

    const argFile = writeArgFile({
      sessionId: payload.sessionId,
      transcriptPath,
      cwd: payload.cwd,
      skipLens: !!payload.skipLens,
      lockDir: lockHeld ? projectDir : null,
      ...(payload.sweep ? { sweep: payload.sweep } : {}),
    })
    const lockDir = projectDir
    const pid = spawnWorker(cmd, argFile, projectDir, err => {
      if (lockHeld && lockDir) releaseLock(lockDir)
      if (!warnedSpawn) {
        warnedSpawn = true
        console.error('⚠️ content-lens: worker spawn failed:', err?.message)
      }
    })
    return { status: 'spawned', pid, projectDir, worker: cmd.worker }
  } catch (err) {
    if (lockHeld && projectDir) releaseLock(projectDir)
    const msg = err instanceof Error ? err.message : String(err)
    if (!warnedSpawn) {
      warnedSpawn = true
      console.error('⚠️ content-lens: launch failed:', msg)
    }
    return { status: 'error', error: msg }
  }
}

// Session-end Library run. Compaction (the hook trigger) needs ~750k tokens on a
// 1M window, so it almost never fires; the agent also launches the Library when a
// session ends (disconnect, switch, cleanup). The worker is idempotent per period.
type LastRun = { at: string; session: string; reason: string; status: LensLaunchResult['status']; attempt?: number }
let lastRun: LastRun | null = null
// The last launch that actually spawned a worker: a later locked / no-key attempt does not erase it (#270).
let lastSpawned: LastRun | null = null
export const lastLibraryRun = () => lastRun

/** Sessions still running on this machine (set by the agent); retries and sweeps never touch them. */
let liveSessions: () => string[] = () => []
let liveWriter: ReturnType<typeof setInterval> | null = null
/** Also keeps <osb-library>/live-sessions.json current (every 30s, written only on change), so a running sweep sees sessions that go live. */
export function setLibraryLiveSessions(fn: () => string[]): void {
  liveSessions = fn
  const write = () => {
    try {
      writeLiveSessions(liveSessions())
    } catch {
      /* best-effort */
    }
  }
  write()
  if (!liveWriter) {
    liveWriter = setInterval(write, 30_000)
    liveWriter.unref?.()
  }
}

/** A session end that found its project locked is retried after the lock can have expired (#268). */
export const sessionEndRetry = { delayMs: LOCK_TTL_MS + 60_000, max: 3 }
const retries = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * `live` = sessions still running on this machine (never swept). The worker writes this
 * session's page, then runs the catch-up sweep. When another worker holds this project's
 * lock, a standalone sweep is launched for the other sessions, and this launch is retried
 * (up to sessionEndRetry.max times) unless the session is live again by then.
 */
export function launchLibraryOnSessionEnd(
  sessionId: string | null | undefined, cwd: string | undefined, reason: string, live: string[] = liveSessions(), attempt = 0,
): LastRun | null {
  if (!sessionId) return null
  // Follow-through first, independent of the Library's per-project lock and its in-process retries.
  if (!attempt && cwd) void launchLoopsFlush({ sessionId, cwd }, reason)
  // Per-request outcome records (#843): local, after this tick, loaded only when a session ends.
  if (!attempt && cwd) setImmediate(() => { void import('../outcomes.js').then(m => m.writeOutcomes(sessionId, cwd)).catch(err => console.warn('⚠️ outcomes: write failed:', err instanceof Error ? err.message : err)) })
  const exclude = live.filter(id => id && id !== sessionId)
  const r = launchCompactionLens({ sessionId, cwd, skipLens: true, sweep: { exclude, trigger: `session-end:${reason}` } })
  lastRun = { at: new Date().toISOString(), session: sessionId.slice(0, 8), reason, status: r.status, ...(attempt ? { attempt } : {}) }
  console.log(`📚 library on session end (${reason}${attempt ? `, retry ${attempt}` : ''}): ${lastRun.session} → ${r.status}`)
  if (r.status === 'spawned') lastSpawned = lastRun
  if (r.status === 'locked' || r.status === 'unlockable') {
    if (!attempt) launchLibrarySweep(exclude, `session-end:${reason}`)
    retryLater(`end:${sessionId}`, attempt, () => {
      if (liveSessions().includes(sessionId)) return // resumed: its next end launches again
      launchLibraryOnSessionEnd(sessionId, cwd, reason, liveSessions(), attempt + 1)
    })
  }
  return lastRun
}

/** One bounded retry chain per key: run `fn` after sessionEndRetry.delayMs, while attempts < max. */
function retryLater(key: string, attempt: number, fn: () => void): void {
  if (attempt >= sessionEndRetry.max || retries.has(key)) return
  const timer = setTimeout(() => {
    retries.delete(key)
    fn()
  }, sessionEndRetry.delayMs)
  timer.unref?.()
  retries.set(key, timer)
}

/**
 * The PostCompact launch, with the same bounded retry as a session end: a compaction that finds
 * its project locked (a sweep page or a session-end worker is running there) is launched again
 * once the lock can have gone, instead of being dropped.
 */
export function launchCompactionLensWithRetry(payload: LensLaunchPayload, attempt = 0): LensLaunchResult {
  const r = launchCompactionLens(payload)
  if (r.status === 'locked') retryLater(`compact:${payload.sessionId}`, attempt, () => launchCompactionLensWithRetry(payload, attempt + 1))
  return r
}

/**
 * Catch-up sweep (lens-library-sweep.ts) in a detached worker: every unwritten period and
 * past-day digest on this machine, newest first, capped per run. The machine-wide sweep lock
 * is taken here, so two sweeps never run at once; the worker inherits and releases it.
 */
export function launchLibrarySweep(live: string[], trigger: string): LensLaunchResult {
  const home = libraryHomeDir()
  let lockHeld = false
  try {
    const cmd = workerOrSkip()
    if ('status' in cmd) return cmd
    mkdirSync(home, { recursive: true })
    if (!acquireLock(home)) return { status: 'locked', projectDir: home }
    lockHeld = true
    if (sweepCoolingDown()) {
      releaseLock(home)
      lockHeld = false
      return { status: 'cooldown' }
    }
    writeLiveSessions(live)
    const argFile = writeArgFile({ sweep: { exclude: live.filter(Boolean), trigger }, sweepLockHeld: true })
    const pid = spawnWorker(cmd, argFile, home, err => {
      releaseLock(home)
      writeSweepStatus({ status: 'error', trigger, at: new Date().toISOString(), errors: [{ kind: 'spawn', message: String(err?.message ?? err).slice(0, 160) }] }, home)
    })
    console.log(`📚 library sweep (${trigger}) → spawned`)
    return { status: 'spawned', pid, projectDir: home, worker: cmd.worker }
  } catch (err) {
    if (lockHeld) releaseLock(home)
    const msg = err instanceof Error ? err.message : String(err)
    console.error('⚠️ library sweep: launch failed:', msg)
    return { status: 'error', error: msg }
  }
}

/**
 * The /health view of the Library: the last launches, and the sweep status file (survives
 * restarts). Counts, timestamps and status / error codes only: no ids, days, costs, messages
 * or paths (/health is public).
 */
export function librarySweepHealth(): Record<string, unknown> {
  const s = readSweepStatus()
  const launch = (r: LastRun | null) => (r ? { at: r.at, reason: r.reason, status: r.status, ...(r.attempt ? { attempt: r.attempt } : {}) } : null)
  const codes = (errs: SweepError[] = []) => errs.reduce<Record<string, number>>((n, e) => ((n[e.kind] = (n[e.kind] ?? 0) + 1), n), {})
  return {
    lastRun: launch(lastRun),
    lastSpawned: launch(lastSpawned),
    pendingRetries: retries.size,
    lastStep: s?.lastStep ? { at: s.lastStep.at, status: s.lastStep.status } : null,
    backlog: s?.backlog ?? null,
    lastSweep: s?.at
      ? {
          status: s.status, trigger: s.trigger.replace(/[^a-z_:-]/gi, '').slice(0, 40), at: s.at, finishedAt: s.finishedAt ?? null,
          pagesWritten: s.pagesWritten, digestsWritten: s.digestsWritten, modelCalls: s.modelCalls, capHit: !!s.capHit, errors: codes(s.errors),
        }
      : null,
    workerError: s?.workerError ? { at: s.workerError.at, kind: s.workerError.kind } : null,
  }
}

// ── Follow-through (#378): file a session's open items in a detached worker ──

/** ON by default; kill switch: OSBORN_FOLLOW_THROUGH=0 | off | false | no. */
export function isFollowThroughEnabled(): boolean {
  return envFlagUnlessOff(process.env.OSBORN_FOLLOW_THROUGH)
}

export type LoopsFlushTarget = { sessionId: string; cwd: string } | 'drain' | 'last' | { sweep: string[] }
export type LoopsFlushResult = 'spawned' | 'disabled' | 'no-worker' | 'error'

/**
 * Spawn the loops-flush worker detached. Resolves once the child has actually
 * spawned (then unrefs it) or failed, so an exit path can await it before
 * process.exit instead of trusting a timer. The worker takes its own per-session
 * lock; overlapping launches serialize there.
 */
export function launchLoopsFlush(target: LoopsFlushTarget, reason: string, timeoutMs = 2000): Promise<LoopsFlushResult> {
  if (!isFollowThroughEnabled()) return Promise.resolve('disabled')
  const cmd = resolveWorkerCommand('loops-flush-worker')
  if (!cmd) return Promise.resolve('no-worker')
  const args = target === 'drain' ? ['--drain'] : target === 'last' ? ['--last']
    : 'sweep' in target ? ['--drain', '--idle-min', '25', ...(target.sweep.length ? ['--skip', target.sweep.join(',')] : [])]
    : ['--session', target.sessionId, '--cwd', target.cwd]
  return new Promise<LoopsFlushResult>((resolve) => {
    let child: ChildProcess
    try {
      const logDir = join(claudeDir(), 'osb-loops')
      mkdirSync(logDir, { recursive: true })
      child = spawnDetached([...cmd.args, ...args, '--reason', reason], join(logDir, 'follow-through.log'))
    } catch (err) {
      console.error('⚠️ follow-through: launch failed:', err instanceof Error ? err.message : err)
      resolve('error')
      return
    }
    const timer = setTimeout(() => resolve('error'), timeoutMs)
    timer.unref?.()
    child.once('spawn', () => {
      clearTimeout(timer)
      child.unref()
      console.log(`📌 follow-through flush (${reason}) → spawned`)
      resolve('spawned')
    })
    child.once('error', (err) => {
      clearTimeout(timer)
      console.error('⚠️ follow-through: worker spawn failed:', err?.message)
      resolve('error')
    })
  })
}

/**
 * Exit paths with no live brain (idle exit, memory recycle, stop signals): file the last
 * foreground session's open items, wait until the worker has spawned, then exit after
 * `delayMs` (the log tee's beat).
 *
 * Best-effort on a Fly stop: the machine may be torn down before the detached worker
 * finishes. The reliable path there is the next boot's drain (`launchLoopsFlush('drain')`,
 * 120s after start); the flush lock's TTL (LOOPS_LOCK_TTL_MS, 90s) is shorter, so a lock
 * left by a worker killed with the machine never blocks it.
 */
export async function flushLastSessionThenExit(reason: string, code: number, delayMs: number, boxMs?: number): Promise<void> {
  return exitAfterFlush({
    flush: async () => {
      // The encoder holds the tail of the current take; without this a machine that stops
      // (idle-exit, Fly stop, memory recycle) keeps only what ffmpeg happened to have
      // flushed. Imported here, not at module scope: loops-flush-worker and
      // lens-library-sweep import this file and would otherwise load the LiveKit SDK at
      // boot. Bounded too — exitAfterFlush only guarantees the exit when given boxMs, and
      // three of its four callers pass none, so a wedged encoder would strand the flush.
      const { finishRecording } = await import('../session-recorder.js')
      const { settleWithin } = await import('../lib/settle-within.js')
      if (!(await settleWithin(finishRecording(reason), 5000))) console.warn('⚠️ recording close timed out on exit')
      const last = readLastSession()
      if (last) await launchLoopsFlush({ sessionId: last.id, cwd: last.cwd }, reason)
    },
    exit: (c) => process.exit(c), code, delayMs, boxMs,
  })
}

/**
 * Run `flush`, then `exit(code)` after `delayMs`. With `boxMs` the exit is guaranteed by then even
 * if `flush` never settles (hard memory recycle: the process is about to OOM). A throwing flush
 * never blocks the exit.
 */
export async function exitAfterFlush(o: { flush: () => Promise<void>; exit: (code: number) => void; code: number; delayMs: number; boxMs?: number }): Promise<void> {
  if (o.boxMs !== undefined) setTimeout(() => o.exit(o.code), o.boxMs)
  try { await o.flush() } catch { /* never blocks the exit */ }
  setTimeout(() => o.exit(o.code), o.delayMs)
}
