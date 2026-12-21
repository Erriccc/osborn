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
 * observability setting we don't control.
 *
 * ffmpeg comes from @livekit/av, a direct dependency of @livekit/agents that ships a
 * per-platform binary; the SDK points fluent-ffmpeg at it and falls back to PATH.
 *
 * OFF unless OSBORN_RECORD_AUDIO=on. Recording a conversation is a legal act — in a
 * two-party-consent state every participant has to be told — so it is a deliberate
 * per-machine switch and never a default.
 */
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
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

/** The directory lens-audio.ts reads (lens-audio.ts:78). One name for one place. */
const RECORD_DIR = process.env.OSBORN_RECORDINGS_DIR || '/workspace/recordings'
/** Recordings share the volume with the checkouts, which has already run to 80% full
 *  (#429), so the directory is capped and pruned oldest-first after every session. */
const CAP_BYTES = (envWholeNumber(process.env.OSBORN_RECORD_CAP_MB) || 512) * 1024 * 1024
/** Closing the encoder means waiting on an ffmpeg child; every call is bounded. */
const CLOSE_MS = 5000

export const audioRecordingOn = (): boolean => envFlagOn(process.env.OSBORN_RECORD_AUDIO)

type Active = { takeDir: string; file: string; room: string; session: AgentSession; startedAt: number }
let active: Active | null = null
let takeSessionId: string | null = null

/** Name the finished file after the Claude session, which the SDK only assigns once the
 *  session is under way — called from index.ts's `session_id` handler. */
export function noteRecordingSession(sessionId: string): void {
  takeSessionId = sessionId
}

const contexts = new WeakMap<Room, JobContext>()

const localJobContext = (room: Room, roomName: string, dir: string): JobContext => {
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

/**
 * Start a voice session, recording it when recording is on.
 *
 * Always calls `session.start` exactly once. Anything that goes wrong setting the
 * recording up falls back to the plain start — a recorder must never cost the user
 * their session.
 */
export async function startSession(
  session: AgentSession,
  opts: { agent: Agent; room: Room },
  roomName: string,
): Promise<void> {
  // Any take still open belongs to the session being replaced. Closed here rather than at
  // the call sites, three of which close a session through closeSessionBounded and never
  // reach destroyRoomSession. Bounded: a wedged encoder must not hold up a restart.
  if (active && !(await settleWithin(finishRecording('session-replaced'), CLOSE_MS))) {
    console.warn('⚠️ previous recording did not close in time — continuing')
  }
  if (!audioRecordingOn()) {
    await session.start(opts)
    return
  }
  let ctx: JobContext | null = null
  let takeDir = ''
  try {
    // RecorderIO writes a fixed `audio.ogg` into the session directory, so each take gets
    // its own; it is renamed into the flat <sessionId>.ogg shape when the take closes.
    takeDir = path.join(RECORD_DIR, `.take-${new Date().toISOString().replace(/[:.]/g, '-')}`)
    await mkdir(takeDir, { recursive: true })
    ctx = localJobContext(opts.room, roomName, takeDir)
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
  await runWithJobContextAsync(ctx, () => session.start({ ...opts, record }))
  active = { takeDir, file: path.join(takeDir, 'audio.ogg'), room: roomName, session, startedAt: Date.now() }
  takeSessionId = null
}

/**
 * Close the encoder and publish the take under the name lens-audio looks for. Safe to
 * call on any teardown path, and a no-op when nothing is recording.
 */
export async function finishRecording(reason: string): Promise<void> {
  const rec = active
  if (!rec) return
  active = null
  const sessionId = takeSessionId
  takeSessionId = null
  try {
    // The SDK closes _recorderIO when the session closes, but destroyRoomSession drops the
    // socket without closing the session — flushing here is what puts the last seconds of
    // audio in the file rather than in a dead pipe.
    const io = (rec.session as unknown as { _recorderIO?: { recording: boolean; close(): Promise<void> } })._recorderIO
    if (io?.recording) await io.close()
    const size = await stat(rec.file).then((s) => s.size).catch(() => 0)
    if (size > 0) {
      // lens-audio.ts:71-81 wants <id>.<ext> plus an optional <id>.json holding startedAt.
      // Without a session id the take is still kept, just not alignable to a transcript.
      const base = sessionId || `${rec.room}-${new Date(rec.startedAt).toISOString().replace(/[:.]/g, '-')}`
      await rename(rec.file, path.join(RECORD_DIR, `${base}.ogg`))
      await writeFile(
        path.join(RECORD_DIR, `${base}.json`),
        JSON.stringify(
          {
            startedAt: new Date(rec.startedAt).toISOString(),
            room: rec.room,
            machine: process.env.FLY_APP_NAME || null,
            seconds: Math.round((Date.now() - rec.startedAt) / 1000),
            endedBy: reason,
          },
          null,
          2,
        ),
      )
      console.log(`🎙️ recording saved (${reason}): ${base}.ogg — ${(size / 1024 / 1024).toFixed(1)} MB`)
    }
    // Always, including the nothing-was-written case: an abandoned take directory is
    // invisible to prune and would sit on the volume forever.
    await rm(rec.takeDir, { recursive: true, force: true })
  } catch (err) {
    console.error('⚠️ failed to close the recording:', err)
  }
  // Detached: this runs on the teardown path, ahead of a disconnect that is deliberately
  // time-boxed, and an rm is not something a hang-up should wait for.
  void prune()
}

/** Newest first. */
async function listRecordings(): Promise<{ base: string; bytes: number; modified: number }[]> {
  const out: { base: string; bytes: number; modified: number }[] = []
  for (const name of await readdir(RECORD_DIR).catch(() => [] as string[])) {
    if (!name.endsWith('.ogg')) continue
    const s = await stat(path.join(RECORD_DIR, name)).catch(() => null)
    if (s) out.push({ base: name.slice(0, -4), bytes: s.size, modified: s.mtimeMs })
  }
  return out.sort((a, b) => b.modified - a.modified)
}

/** Delete oldest recordings, and their sidecars, until the directory fits under the cap. */
async function prune(): Promise<void> {
  try {
    const entries = await listRecordings()
    let total = entries.reduce((n, e) => n + e.bytes, 0)
    for (const e of [...entries].reverse()) {
      if (total <= CAP_BYTES) break
      await rm(path.join(RECORD_DIR, `${e.base}.ogg`), { force: true })
      await rm(path.join(RECORD_DIR, `${e.base}.json`), { force: true })
      total -= e.bytes
      console.log(`🧹 pruned recording ${e.base} (over the ${CAP_BYTES / 1024 / 1024} MB cap)`)
    }
  } catch (err) {
    console.error('⚠️ recording prune failed:', err)
  }
}
