/**
 * session-recorder.ts — real session audio, without the worker framework.
 *
 * Two gaps meet here. The SDK records a voice session only inside a job entrypoint:
 * voice/agent_session.ts puts the entire RecorderIO path behind `getJobContext(false)`,
 * and osborn connects its own Room rather than taking a dispatched job — the same gap
 * turn-detector-shim.ts works around. Meanwhile lens-audio.ts has been looking for
 * session recordings since October and finding none, because nothing in the stack wrote
 * one ("LiveKit egress is not enabled today", lens-audio.ts:4).
 *
 * So: hand the SDK the JobContext it looks for, and land the file exactly where
 * lens-audio already looks — `$OSBORN_RECORDINGS_DIR/<sessionId>.ogg` beside a
 * `<sessionId>.json` sidecar carrying `startedAt`. That sidecar is what lets
 * alignRecording() give a period map exact clip offsets instead of approximate ones.
 *
 * The job is marked `fakeJob`, the SDK's own flag for a locally-synthesized job, which
 * makes the room-bound calls and the LiveKit Cloud upload no-ops — the audio stays on
 * the volume, so retention is ours and nothing lands in a LiveKit project whose
 * observability setting we don't control. The price of entering a framework path whose
 * lifecycle never runs is that we own its housekeeping: see the event drain below.
 *
 * ffmpeg comes from @livekit/av, a direct dependency of @livekit/agents that ships a
 * per-platform binary; the SDK points fluent-ffmpeg at it and falls back to PATH.
 *
 * OFF unless OSBORN_RECORD_AUDIO=on. Recording a conversation is a legal act — in a
 * two-party-consent state every participant has to be told — so it is a deliberate
 * per-machine switch and never a default.
 */
import { access, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Room } from '@livekit/rtc-node'
import {
  JobContext,
  JobProcess,
  runWithJobContextAsync,
  type Agent,
  type AgentSession,
  type RunningJobInfo,
} from '@livekit/agents'
import { envFlagOn, envWholeNumber } from './env-keys.js'
import { settleWithin } from './lib/settle-within.js'

/** The one directory lens-audio.ts reads (lens-audio.ts:78). No fallback: it looks only
 *  here or under a project dir, so a default of our own would write where nothing reads.
 *  Read per call, like the flag below — a key can arrive after import through /secrets. */
const recordDir = (): string => process.env.OSBORN_RECORDINGS_DIR || ''
/** Recordings share the volume with the checkouts, which has already run to 80% full
 *  (#429), so the directory is capped and pruned oldest-first after every session. */
const DEFAULT_CAP_MB = 512
/** Above this (1 TB) a value is not a plausible cap: it falls back like a malformed one. */
const MAX_CAP_MB = 1024 * 1024
/** OSBORN_RECORD_CAP_MB: a whole number of MB, 1 or more. Unset is the default; 0 and
 *  anything malformed ("512MB", "-1", "1.5") also fall back to the default, never to
 *  "uncapped" (a cap of 0 reads as "keep nothing", so it must not mean unlimited). */
export function parseCapMb(value: string | undefined): { mb: number; warning: string | null } {
  if (value === undefined || value.trim() === '') return { mb: DEFAULT_CAP_MB, warning: null }
  const n = envWholeNumber(value)
  if (n !== undefined && Number.isFinite(n) && n >= 1 && n <= MAX_CAP_MB) return { mb: n, warning: null }
  return { mb: DEFAULT_CAP_MB, warning: `OSBORN_RECORD_CAP_MB=${JSON.stringify(value)} is not a whole number of MB (1 to ${MAX_CAP_MB}); using ${DEFAULT_CAP_MB}` }
}
let loggedCap: string | undefined | null = null
const capBytes = (): number => {
  const raw = process.env.OSBORN_RECORD_CAP_MB
  const { mb, warning } = parseCapMb(raw)
  if (loggedCap !== raw) {
    loggedCap = raw
    if (warning) console.warn(`⚠️ ${warning}`)
    else console.log(`🎙️ recording cap: ${mb} MB`)
  }
  return mb * 1024 * 1024
}
/** lens-audio.ts:78 only looks up ids matching this, so the writer holds itself to it. */
const SAFE_NAME = /^[A-Za-z0-9._-]{1,128}$/
/** A file base lens-audio can find and that cannot leave the directory: the session id when
 *  it passes the reader's rule (and is not a dot name), else the room-timestamp name with
 *  unsafe characters replaced. */
export function recordingBase(seenId: string | null, room: string, startedAt: number): string {
  if (seenId && SAFE_NAME.test(seenId) && !/^[.]+$/.test(seenId)) return seenId
  const stamp = new Date(startedAt).toISOString().replace(/[:.]/g, '-')
  const roomPart = room.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'room'
  return `${roomPart}-${stamp}`
}
/** Closing the encoder means waiting on an ffmpeg child, so the wait is bounded. */
const CLOSE_MS = 3000
/** How often the recorded-event array is emptied while a take runs. */
const DRAIN_MS = 30_000

const recordingOn = (): boolean => envFlagOn(process.env.OSBORN_RECORD_AUDIO)

type Active = {
  /** The recordings directory when this take started: the file is published there, never
   *  into a re-read of the env var. */
  dir: string
  takeDir: string
  file: string
  room: string
  session: AgentSession
  startedAt: number
  sessionId: () => string | null
  /** Last id seen while THIS take was the live one. currentLLM is reassigned before the
   *  next startSession runs, so reading the getter at close time would name the take after
   *  the session that replaced it — and on crash recovery rename it over its own successor. */
  seenId: string | null
  drain: ReturnType<typeof setInterval>
}
let active: Active | null = null
/** Take dirs whose encoder close is still in flight. `active` is already null by then, so
 *  prune's own guard cannot see them; without this a timed-out close is "recovered" while
 *  ffmpeg is still writing. */
const closing = new Set<string>()

/** A name in `dir` that no earlier take took: two takes can share a seenId (an auto-recovery
 *  split of one session), and a bare rename would overwrite the first. */
const freeBase = async (dir: string, base: string): Promise<string> => {
  for (let i = 0; ; i++) {
    const b = i ? `${base}-${i + 1}` : base
    const taken = await Promise.all([`${b}.ogg`, `${b}.json`].map((f) => access(path.join(dir, f)).then(() => true, () => false)))
    if (!taken.some(Boolean)) return b
  }
}

const contexts = new WeakMap<Room, JobContext>()

const localJobContext = (room: Room, dir: string): JobContext => {
  const roomName = room.name || 'room'
  // One context per Room. The constructor subscribes to ParticipantConnected/Disconnected
  // and nothing unsubscribes, and auto-recovery starts a new session on the SAME Room — a
  // context per start would stack listeners until node warns. Reused instead, with the two
  // fields a fresh session needs reset here.
  const existing = contexts.get(room)
  if (existing) {
    existing._sessionDirectory = dir
    // agent_session.ts throws when a second session starts under a context that already
    // has a primary and `record` is given explicitly; the previous session is over.
    existing._primaryAgentSession = undefined
    return existing
  }
  // The SDK types `job` as the Job protobuf and `inferenceExecutor` as a live executor. A
  // locally-synthesized job has neither; it reads only the fields set here, and the executor
  // is unreachable because this session's turn detection goes through turn-detector-shim.ts
  // rather than the job's inference channel.
  const info = {
    acceptArguments: { name: 'osborn', identity: room.localParticipant?.identity ?? 'osborn-agent', metadata: '' },
    job: { id: path.basename(dir), room: { name: roomName, sid: '' }, agentName: 'osborn', enableRedaction: false, attributes: {} },
    url: process.env.LIVEKIT_URL || '',
    token: '',
    workerId: 'local',
    fakeJob: true,
  } as unknown as RunningJobInfo
  const noInference = {
    doInference: async () => {
      throw new Error('no inference executor in a locally-synthesized job')
    },
  }
  // JobContext builds a pino child in its constructor, so the SDK logger has to exist
  // first — index.ts:24 calls initializeLogger() at module load, well before any session.
  const ctx = new JobContext(
    new JobProcess(),
    info,
    room,
    () => {},
    () => {},
    noInference as unknown as ConstructorParameters<typeof JobContext>[5],
  )
  ctx._sessionDirectory = dir
  contexts.set(room, ctx)
  return ctx
}

/** AgentSession.emit() appends EVERY event to _recordedEvents while recording is on
 *  (agent_session.js:350-353), and the only drain is the job lifecycle (job.js:370), which
 *  a locally-synthesized job never reaches. Unbounded growth on a process that already
 *  hard-recycles on heap, so the take empties it as it goes — nothing reads the array,
 *  because the session report it feeds is never built. */
const drainEvents = (session: AgentSession): void => {
  const s = session as unknown as { _recordedEvents?: unknown[] }
  if (s._recordedEvents?.length) s._recordedEvents = []
}

/** Empty the event array and re-read the session id, both while this take is still live.
 *  Never called once the take is closing: the getter may already name the replacement. */
const tick = (rec: Active): void => {
  drainEvents(rec.session)
  rec.seenId = rec.sessionId() ?? rec.seenId
}

/**
 * Start a voice session, recording it when recording is on.
 *
 * Always calls `session.start` exactly once. Anything that goes wrong setting the
 * recording up falls back to the plain start — a recorder must never cost the user
 * their session. `sessionId` is read at the END of the take, not here: the SDK assigns
 * it after the session is under way, and on a resume it is known up front but never
 * re-announced.
 */
export async function startSession(
  session: AgentSession,
  opts: { agent: Agent; room: Room },
  sessionId: () => string | null,
): Promise<void> {
  // Any take still open belongs to the session being replaced. Closed here rather than at
  // the call sites, three of which close a session through closeSessionBounded and never
  // reach destroyRoomSession.
  await finishRecording('session-replaced')
  if (!recordingOn()) {
    await session.start(opts)
    return
  }
  let ctx: JobContext | null = null
  let takeDir = ''
  try {
    const dir = recordDir()
    if (!dir) throw new Error('OSBORN_RECORD_AUDIO=on but OSBORN_RECORDINGS_DIR is unset')
    // RecorderIO writes a fixed `audio.ogg` into the session directory, so each take gets
    // its own; it is renamed into the flat <sessionId>.ogg shape when the take closes.
    takeDir = path.join(dir, `.take-${new Date().toISOString().replace(/[:.]/g, '-')}`)
    await mkdir(takeDir, { recursive: true })
    ctx = localJobContext(opts.room, takeDir)
  } catch (err) {
    console.error('⚠️ could not set up audio recording — starting the session without it:', err)
    ctx = null
  }
  if (!ctx) {
    await session.start(opts)
    return
  }
  // transcript/traces/logs stay off: those are the categories that upload to LiveKit
  // Cloud. Audio alone keeps the recorder local.
  const record = { audio: true, transcript: false, traces: false, logs: false }
  try {
    await runWithJobContextAsync(ctx, () => session.start({ ...opts, record }))
  } catch (err) {
    // The reused context's primary-session reset (above) is the only thing keeping
    // agent_session.ts from throwing here, and this throw is outside the setup try —
    // it would cost the user the session, not just the recording. start() returns early
    // if it did begin, so retrying plainly is safe either way.
    console.error('⚠️ recorded start failed — starting the session without recording:', err)
    await rm(takeDir, { recursive: true, force: true }).catch(() => {})
    await session.start(opts)
    return
  }
  const rec: Active = {
    dir: path.dirname(takeDir),
    takeDir,
    file: path.join(takeDir, 'audio.ogg'),
    room: opts.room.name || 'room',
    session,
    startedAt: Date.now(),
    sessionId,
    // A resumed session already knows its id here; a fresh one gets it on the first tick.
    seenId: sessionId(),
    drain: setInterval(() => tick(rec), DRAIN_MS),
  }
  rec.drain.unref()
  active = rec
}

/**
 * Close the encoder and publish the take under the name lens-audio looks for. Safe to
 * call on any teardown path, and a no-op when nothing is recording. Never throws and
 * never waits on the encoder longer than CLOSE_MS, because every caller is either a
 * teardown path that is itself time-boxed or an exit path that must not be stranded.
 */
export async function finishRecording(reason: string): Promise<void> {
  const rec = active
  if (!rec) return
  active = null
  clearInterval(rec.drain)
  try {
    // The SDK closes _recorderIO when the session closes, but destroyRoomSession drops the
    // socket without closing the session — flushing here is what puts the last seconds of
    // audio in the file rather than in a dead pipe.
    const io = (rec.session as unknown as { _recorderIO?: { recording: boolean; recordingStartedAt?: number; close(): Promise<void> } })._recorderIO
    let closeError: unknown = null
    let closed = true
    if (io?.recording) {
      closing.add(rec.takeDir)
      // settleWithin maps a rejection to "settled", so the error is kept on the side.
      const pending = io.close().catch((err) => { closeError = err })
      closed = await settleWithin(pending, CLOSE_MS)
      if (!closed) void pending.finally(() => { closing.delete(rec.takeDir); void prune() })
      else closing.delete(rec.takeDir)
    }
    drainEvents(rec.session)
    if (!closed) {
      // ffmpeg still holds the file. Renaming it now would move a file mid-write, so the
      // take stays in `closing`, out of prune's reach, until the close settles; prune then
      // publishes it as a recovery.
      console.warn(`🎙️ recording close timed out (${reason}) — left in ${path.basename(rec.takeDir)} for recovery`)
      return
    }
    if (closeError) console.error(`⚠️ recording encoder close failed (${reason}) — the file may be truncated:`, closeError)
    const size = await stat(rec.file).then((s) => s.size).catch(() => 0)
    if (size > 0) {
      // lens-audio.ts:71-81 wants <id>.<ext> plus an optional <id>.json holding startedAt.
      // Read now, not at start: ClaudeLLM announces session_id only when it had none, so a
      // resumed or auto-recovered session would otherwise land under an unfindable name.
      // The encoder's own t=0, which is what the offsets are measured from; the moment
      // start() resolved is systematically later (recorder_io.js:157).
      const startedAt = io?.recordingStartedAt ?? rec.startedAt
      const base = recordingBase(rec.seenId, rec.room, rec.startedAt)
      const name = await freeBase(rec.dir, base)
      await rename(rec.file, path.join(rec.dir, `${name}.ogg`))
      await writeFile(
        path.join(rec.dir, `${name}.json`),
        JSON.stringify(
          {
            startedAt: new Date(startedAt).toISOString(),
            room: rec.room,
            machine: process.env.FLY_APP_NAME || null,
            seconds: Math.round((Date.now() - rec.startedAt) / 1000),
            endedBy: reason,
            ...(closeError ? { closeFailed: true } : {}),
          },
          null,
          2,
        ),
      )
      console.log(`🎙️ recording saved (${reason}): ${name}.ogg — ${(size / 1024 / 1024).toFixed(1)} MB`)
    }
    // Always, including the nothing-was-written and timed-out cases: an abandoned take
    // directory is bytes on the volume that the cap below can never account for.
    await rm(rec.takeDir, { recursive: true, force: true })
  } catch (err) {
    console.error('⚠️ failed to close the recording:', err)
  }
  // Detached: this runs on the teardown path, ahead of a disconnect that is deliberately
  // time-boxed, and an rm is not something a hang-up should wait for.
  void prune()
}

/** Publish takes a crash or a timed-out close left behind, then keep the directory under
 *  the cap, oldest first. Recovery comes first on purpose: a SIGKILL, an OOM or a Fly stop
 *  that misses the signal handler is exactly the case where the audio is wanted most, and
 *  deleting those bytes to satisfy a size cap would throw away the only copy. */
export async function prune(): Promise<void> {
  // One pass at a time: every finish fires a detached prune, and two passes racing on the
  // same orphan would make the loser's rename throw.
  const run = pruneChain.then(pruneOnce, pruneOnce)
  pruneChain = run.catch(() => {})
  return run
}
let pruneChain: Promise<void> = Promise.resolve()

async function pruneOnce(): Promise<void> {
  const dir = recordDir()
  if (!dir) return
  const cap = capBytes()
  const takes: { base: string; bytes: number; modified: number }[] = []
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (name.startsWith('.take-')) {
      // Never the take recording right now: prune runs detached, so a session can have
      // started since it was scheduled.
      const orphan = path.join(dir, name)
      if (orphan === active?.takeDir || closing.has(orphan)) continue
      try {
        const s = await stat(path.join(orphan, 'audio.ogg')).catch(() => null)
        if (s?.size) {
          // No session id survives a crash, so it lands under the take's own timestamp —
          // not alignable to a transcript, but playable and kept.
          const base = await freeBase(dir, `recovered-${name.slice('.take-'.length)}`)
          await rename(path.join(orphan, 'audio.ogg'), path.join(dir, `${base}.ogg`))
          // mtime is when writing STOPPED, so it is recorded as `endedAt` and no `startedAt`
          // is claimed: alignRecording treats any sidecar startedAt as exact.
          await writeFile(path.join(dir, `${base}.json`), JSON.stringify({ endedAt: new Date(s.mtimeMs).toISOString(), endedBy: 'recovered-after-crash' }, null, 2))
          console.log(`🎙️ recovered an interrupted recording: ${base}.ogg`)
          // Counted against the cap in this same pass.
          takes.push({ base, bytes: s.size, modified: s.mtimeMs })
        }
        await rm(orphan, { recursive: true, force: true })
      } catch (err) {
        console.error(`⚠️ could not recover ${name}:`, err)
      }
      continue
    }
    if (!name.endsWith('.ogg')) continue
    const s = await stat(path.join(dir, name)).catch(() => null)
    if (s) takes.push({ base: name.slice(0, -4), bytes: s.size, modified: s.mtimeMs })
  }
  try {
    let total = takes.reduce((n, t) => n + t.bytes, 0)
    // Every take counts, the newest included: a cap that spares one file is not a bound.
    for (const t of takes.sort((a, b) => a.modified - b.modified)) {
      if (total <= cap) break
      await rm(path.join(dir, `${t.base}.ogg`), { force: true })
      await rm(path.join(dir, `${t.base}.json`), { force: true })
      total -= t.bytes
      console.log(`🧹 pruned recording ${t.base} (over the ${cap / 1024 / 1024} MB cap)`)
    }
  } catch (err) {
    console.error('⚠️ recording prune failed:', err)
  }
}
