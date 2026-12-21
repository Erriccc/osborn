/**
 * session-recorder.ts — real session audio, without the worker framework.
 *
 * The SDK records a voice session only inside a job entrypoint: voice/agent_session.ts
 * puts the entire RecorderIO path behind `getJobContext(false)`, and osborn connects
 * its own Room instead of taking a dispatched job — the same gap turn-detector-shim.ts
 * works around. So we hand the SDK the JobContext it looks for and start the session
 * inside it. RecorderIO then mixes the two sides (user left, agent right), pipes them
 * through ffmpeg and writes Ogg/Opus to the volume.
 *
 * `fakeJob: true` is the SDK's own flag for a locally-synthesized job: it turns the
 * room-bound operations and the LiveKit Cloud upload into no-ops, which is what we
 * want — the file stays ours, so retention is ours to set and nothing lands in a
 * project whose observability setting we don't control.
 *
 * OFF unless OSBORN_RECORD_AUDIO=on. Recording a conversation is a legal act — in a
 * two-party-consent state every participant has to be told — so it is a deliberate
 * per-machine switch and never a default.
 */
import { execFile } from 'node:child_process'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Room } from '@livekit/rtc-node'
import {
  JobContext,
  JobProcess,
  runWithJobContextAsync,
  type Agent,
  type AgentSession,
  type RunningJobInfo,
} from '@livekit/agents'

const execFileAsync = promisify(execFile)

const RECORD_DIR = process.env.OSBORN_RECORD_DIR || '/workspace/recordings'
/** The recordings share the volume with the checkouts, which has already run to 80%
 *  full (#429), so the directory is capped and pruned oldest-first after every session. */
const CAP_BYTES = Math.max(1, Number(process.env.OSBORN_RECORD_CAP_MB) || 512) * 1024 * 1024

export const audioRecordingOn = (): boolean =>
  (process.env.OSBORN_RECORD_AUDIO || '').trim().toLowerCase() === 'on'

/** RecorderIO drives ffmpeg through fluent-ffmpeg, which shells out to the binary and
 *  reports a missing one as a stream error mid-session. Checked once up front instead:
 *  a machine without ffmpeg records nothing rather than failing audibly later. */
let ffmpegOk: boolean | null = null
const haveFfmpeg = async (): Promise<boolean> => {
  if (ffmpegOk === null) {
    try {
      await execFileAsync('ffmpeg', ['-version'])
      ffmpegOk = true
    } catch {
      ffmpegOk = false
      console.warn('⚠️ OSBORN_RECORD_AUDIO=on but ffmpeg is not on PATH — not recording')
    }
  }
  return ffmpegOk
}

type Active = { dir: string; file: string; room: string; session: AgentSession; startedAt: number }
let active: Active | null = null

/** A JobContext for a session we own and connected ourselves. */
const contexts = new WeakMap<Room, JobContext>()

const localJobContext = (room: Room, roomName: string, dir: string): JobContext => {
  // One context per Room. The constructor subscribes to ParticipantConnected/Disconnected and
  // nothing unsubscribes, and auto-recovery starts a new session on the SAME Room — a context
  // per start would stack listeners until node warns. Reused instead, with the two fields a
  // fresh session needs reset below.
  const existing = contexts.get(room)
  if (existing) {
    existing._sessionDirectory = dir
    // agent_session.ts throws when a second session starts under a context that already has a
    // primary and `record` is given explicitly; the previous session is over, so clear it.
    existing._primaryAgentSession = undefined
    return existing
  }
  // JobContext builds a pino child in its constructor, so the SDK logger has to exist
  // first — index.ts:24 calls initializeLogger() at module load, well before any session.
  const id = path.basename(dir)
  // The SDK types `job` as the Job protobuf and `inferenceExecutor` as a live executor.
  // A locally-synthesized job has neither; it reads only the fields set here, and the
  // executor is unreachable because this session's turn detection goes through
  // turn-detector-shim.ts rather than the job's inference channel.
  const info = {
    acceptArguments: { name: 'osborn', identity: room.localParticipant?.identity ?? 'osborn-agent', metadata: '' },
    job: { id, room: { name: roomName, sid: '' }, agentName: 'osborn', enableRecording: true, enableRedaction: false, attributes: {} },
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
  // Any take still open belongs to the session being replaced — close it here rather than at
  // the call sites, three of which close a session through closeSessionBounded and never reach
  // destroyRoomSession.
  await finishRecording('session-replaced')
  if (!audioRecordingOn() || !(await haveFfmpeg())) {
    await session.start(opts)
    return
  }
  let ctx: JobContext | null = null
  let dir = ''
  try {
    dir = path.join(RECORD_DIR, `${roomName}-${new Date().toISOString().replace(/[:.]/g, '-')}`)
    await mkdir(dir, { recursive: true })
    ctx = localJobContext(opts.room, roomName, dir)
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
  active = { dir, file: path.join(dir, 'audio.ogg'), room: roomName, session, startedAt: Date.now() }
  console.log(`🎙️ recording this session to ${active.file}`)
}

/** Close the encoder and write the sidecar. Safe to call on every teardown path. */
export async function finishRecording(reason: string): Promise<void> {
  const rec = active
  if (!rec) return
  active = null
  try {
    const io = (rec.session as unknown as { _recorderIO?: { recording: boolean; close(): Promise<void> } })._recorderIO
    if (io?.recording) await io.close()
    await writeFile(
      path.join(rec.dir, 'meta.json'),
      JSON.stringify(
        {
          room: rec.room,
          machine: process.env.FLY_APP_NAME || null,
          startedAt: new Date(rec.startedAt).toISOString(),
          endedAt: new Date().toISOString(),
          seconds: Math.round((Date.now() - rec.startedAt) / 1000),
          endedBy: reason,
        },
        null,
        2,
      ),
    )
    const size = await stat(rec.file).then((s) => s.size).catch(() => 0)
    console.log(`🎙️ recording closed (${reason}): ${rec.file} — ${(size / 1024 / 1024).toFixed(1)} MB`)
  } catch (err) {
    console.error('⚠️ failed to close the recording:', err)
  }
  // Detached: this runs on the teardown path, ahead of a disconnect that is deliberately
  // time-boxed, and an rm of a full directory is not something to make a hang-up wait for.
  void prune().catch((err) => console.error('⚠️ recording prune failed:', err))
}

type RecordingEntry = { name: string; bytes: number; modified: string }

/** Newest first. */
async function listRecordings(): Promise<RecordingEntry[]> {
  const out: RecordingEntry[] = []
  for (const name of await readdir(RECORD_DIR).catch(() => [] as string[])) {
    const file = path.join(RECORD_DIR, name, 'audio.ogg')
    const s = await stat(file).catch(() => null)
    if (s) out.push({ name, bytes: s.size, modified: s.mtime.toISOString() })
  }
  return out.sort((a, b) => b.modified.localeCompare(a.modified))
}

/** Delete oldest recordings until the directory fits under the cap. */
async function prune(): Promise<void> {
  try {
    const entries = await listRecordings()
    let total = entries.reduce((n, e) => n + e.bytes, 0)
    for (const e of [...entries].reverse()) {
      if (total <= CAP_BYTES) break
      await rm(path.join(RECORD_DIR, e.name), { recursive: true, force: true })
      total -= e.bytes
      console.log(`🧹 pruned recording ${e.name} (over the ${CAP_BYTES / 1024 / 1024} MB cap)`)
    }
  } catch (err) {
    console.error('⚠️ recording prune failed:', err)
  }
}
