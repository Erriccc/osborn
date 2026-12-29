// Stateless-workspace support: mirror the user's workspace state to object
// storage (Cloudflare R2) instead of a per-user Fly volume.
//
// WHY: the per-user 20–60 GB volume billed 24/7 was the cost driver, and because
// state lived only on the machine, a billing suspension stranded a month of every
// user's sessions. Moving the workspace to object storage makes the machine
// disposable (scale-to-zero, no volume) and the data durable independent of
// compute — the same fix solves both the cost leak and the trapped-data problem.
//
// TRANSPORT — the agent holds NO storage credential: it asks the frontend for a
// short-lived presigned URL scoped to this user's one object
// (GET /api/state/presign, authed by OSBORN_SYNC_TOKEN), then does a plain
// GET (hydrate) or an S3 multipart upload (checkpoint).
//
// WHAT TRAVELS — a tar.gz rooted at $HOME: .claude/{projects,skills,
// session-manifest.json} plus the small things a restart otherwise loses and
// the user cannot recreate from memory: the GitHub CLI login, git credentials,
// and each repo clone's .env files (the clones themselves are a `git clone`
// away). A legacy archive rooted at ~/.claude (projects/ skills/ — the
// GET /sessions/export layout, which seeded the first machines) is still
// accepted on hydrate.

import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, createWriteStream, createReadStream, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { createGunzip } from 'node:zlib'

type SyncConfig = { frontendUrl: string; syncToken: string }

/**
 * On whenever the machine has its owner's sync token. The frontend URL defaults
 * to the live site exactly as pushover.ts's osbornFrontendUrl() does (not
 * imported: this module must stay free of agent deps so the standalone CLI
 * compiles alone), so a machine provisioned without OSBORN_FRONTEND_URL still syncs.
 */
export function stateSyncConfig(): SyncConfig | null {
  const frontendUrl = (process.env.OSBORN_FRONTEND_URL || 'https://www.voice-native.com').trim().replace(/\/+$/, '')
  const syncToken = (process.env.OSBORN_SYNC_TOKEN || '').trim()
  if (!syncToken) return null
  return { frontendUrl, syncToken }
}

/** Upper bound on one hydrate download, so a trickling store can never hold boot indefinitely. */
const HYDRATE_TIMEOUT_MS = 15 * 60_000

/** One request with a hard deadline (no fetch in the checkpoint path may hang the loop) that must come back 2xx. */
const fetchOk = async (url: string, init: RequestInit, what: string, timeoutMs = 15_000): Promise<Response> => {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`${what} → ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`)
  return res
}

/** A presigned URL for one method on this user's workspace object (plus the multipart subresource, if any). */
async function presign(cfg: SyncConfig, method: 'GET' | 'PUT' | 'POST' | 'DELETE', sub: Record<string, string> = {}): Promise<{ url: string; key: string }> {
  const q = new URLSearchParams({ method, ...sub })
  const res = await fetchOk(`${cfg.frontendUrl}/api/state/presign?${q}`, { headers: { Authorization: `Bearer ${cfg.syncToken}` } }, `presign ${method}`)
  const d = (await res.json()) as { url?: string; key?: string }
  if (!d.url || !d.key) throw new Error('presign: malformed response')
  return { url: d.url, key: d.key }
}

/** Download the object to a local file (streamed). Returns false if absent (404). */
async function getToFile(url: string, destPath: string): Promise<boolean> {
  const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(HYDRATE_TIMEOUT_MS) })
  if (res.status === 404) return false
  if (!res.ok || !res.body) throw new Error(`state GET → ${res.status}`)
  await pipeline(Readable.fromWeb(res.body as any), createWriteStream(destPath))
  return true
}

// `done` settles from the moment of spawn: a spawn failure (tar missing, ENOENT)
// emits 'error' with no 'close', and an unlistened 'error' event crashes the process.
export type TarProc = ReturnType<typeof spawn> & { done: Promise<void> }
export const tarStream = (members: string[]): TarProc => {
  const p = spawn('tar', ['-czf', '-', '-C', home(), ...members], { stdio: ['ignore', 'pipe', 'inherit'] }) as TarProc
  // The archive is taken from a live workspace: a file changing mid-read is tar
  // exit 1 (archive still complete) and the normal case on a busy session; only 2+ is fatal.
  p.done = new Promise<void>((resolve, reject) => {
    p.once('error', reject)
    p.once('close', (code) => (code === 0 || code === 1 ? resolve() : reject(new Error(`tar exit ${code}`))))
  })
  p.done.catch(() => {}) // a failure before tarDone awaits it is not an unhandled rejection
  return p
}
export const tarDone = (p: TarProc) => p.done

const PART_BYTES = 64 * 1024 * 1024
const PART_TIMEOUT_MS = 10 * 60_000

/**
 * Upload the archive straight from tar's stdout as an S3 multipart upload —
 * never a temp file. The machine has no volume and an 8 GB rootfs: image + a
 * 4 GB workspace + a 2 GB tarball on disk left ~150 MB, and a growing workspace
 * would have made every checkpoint ENOSPC. Every part but the last is exactly
 * PART_BYTES (R2 rejects a complete whose parts differ in size), so each PUT
 * has an exact Content-Length however the live workspace changes while tar
 * reads it (a single PUT needs the whole length up front, and a session that
 * is writing makes any pre-count wrong — the two-pass version never completed
 * once on a busy machine). Reading tar one part at a time is the backpressure:
 * tar blocks while a part uploads.
 */
async function putTar(cfg: SyncConfig, members: string[]): Promise<{ size: number; key: string }> {
  const { url: createUrl, key } = await presign(cfg, 'POST')
  const created = await (await fetchOk(createUrl, { method: 'POST', headers: { 'Content-Type': 'application/gzip' } }, 'multipart create')).text()
  const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(created)?.[1]
  if (!uploadId) throw new Error('multipart create: no UploadId')
  const tar = tarStream(members)
  const etags: string[] = []
  let size = 0
  // Chunks (≤64 KiB each from the pipe) are collected and joined once per part;
  // growing one Buffer per chunk would copy ~34 GB per 64 MiB part.
  let pending: Buffer[] = []
  let pendingBytes = 0
  const putPart = async (body: Buffer) => {
    const partNumber = String(etags.length + 1)
    const { url } = await presign(cfg, 'PUT', { uploadId, partNumber })
    const res = await fetchOk(url, { method: 'PUT', headers: { 'Content-Length': String(body.length) }, body }, `part ${partNumber}`, PART_TIMEOUT_MS)
    etags.push(res.headers.get('etag') || '')
    size += body.length
  }
  try {
    for await (const chunk of tar.stdout!) {
      pending.push(chunk as Buffer)
      pendingBytes += (chunk as Buffer).length
      while (pendingBytes >= PART_BYTES) {
        const all = Buffer.concat(pending, pendingBytes)
        await putPart(all.subarray(0, PART_BYTES))
        pending = [all.subarray(PART_BYTES)]
        pendingBytes = all.length - PART_BYTES
      }
    }
    await tarDone(tar)
    if (pendingBytes || etags.length === 0) await putPart(Buffer.concat(pending, pendingBytes))
    const { url: completeUrl } = await presign(cfg, 'POST', { uploadId })
    const xml = `<CompleteMultipartUpload>${etags.map((e, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${e}</ETag></Part>`).join('')}</CompleteMultipartUpload>`
    // Assembling a multi-GB object server-side can outlast the default deadline.
    const done = await (await fetchOk(completeUrl, { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: xml }, 'multipart complete', PART_TIMEOUT_MS)).text()
    // S3 may answer a failed complete with 200 and an <Error> body.
    if (!done.includes('<CompleteMultipartUploadResult')) throw new Error(`multipart complete: ${done.slice(0, 200)}`)
  } catch (e) {
    // Stop tar (a dead reader leaves it blocked on a full pipe forever) and drop
    // the uploaded parts so they do not sit in the bucket as billed garbage.
    tar.kill()
    await presign(cfg, 'DELETE', { uploadId }).then(({ url }) => fetchOk(url, { method: 'DELETE' }, 'multipart abort')).catch(() => {})
    throw e
  }
  return { size, key }
}

const home = () => homedir()
/** Touched after every successful checkpoint; `find -newer` it decides whether the next one has anything to do. */
const stampPath = () => join(home(), '.claude', '.state-checkpoint-stamp')

/**
 * What travels, relative to $HOME — only members that exist (tar errors
 * otherwise). `.claude/session-manifest.json` is the dashboard's session INDEX:
 * without it /sessions cold-crawls every file (30s+ on a big workspace → the
 * dashboard times out → 0 sessions), so a restarted machine must hydrate it.
 * The repo .env files are found one level down (`<repo>/.env*`) plus the
 * frontend/.env.local convention, never inside node_modules or deeper.
 */
export function archiveMembers(): string[] {
  const fixed = ['.claude/projects', '.claude/plans', '.claude/skills', '.claude/session-manifest.json', '.claude/slack.env', '.config/gh', '.git-credentials', '.gitconfig']
  const envFiles: string[] = []
  for (const d of readdirSync(home(), { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith('.')) continue
    for (const f of ['.env', '.env.local', 'frontend/.env.local']) envFiles.push(join(d.name, f))
  }
  return [...fixed, ...envFiles].filter((m) => existsSync(join(home(), m)))
}

const run = promisify(execFile)

/**
 * Which directory the archive is rooted at — $HOME (checkpoints) or ~/.claude
 * (legacy /sessions/export seeds). Read from the first tar header's name field
 * after gunzipping only the first chunk; listing the archive would decompress
 * all of it, doubling boot time.
 */
function archiveRoot(tarPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const gz = createReadStream(tarPath).pipe(createGunzip())
    gz.once('error', reject)
    gz.once('data', (chunk: Buffer) => {
      gz.destroy()
      const first = chunk.subarray(0, 100).toString('utf8').replace(/\0[\s\S]*$/, '')
      resolve(/^(projects|skills|session-manifest\.json)\b/.test(first) ? join(home(), '.claude') : home())
    })
  })
}

export type HydrateResult = 'hydrated' | 'fresh' | 'failed'
/**
 * Pull the user's workspace into $HOME BEFORE the agent serves.
 * 'fresh' when the user has no saved state yet (404) — a new account, safe to
 * checkpoint from. 'failed' when the store exists but could not be read; the
 * caller MUST NOT start checkpoints in that case, or the first one would push
 * this machine's empty workspace over the user's real one. Never throws into
 * boot — the agent still starts on whatever is on disk.
 */
export async function hydrateWorkspace(): Promise<HydrateResult> {
  const cfg = stateSyncConfig()
  if (!cfg) return 'fresh'
  const tmp = mkdtempSync(join(tmpdir(), 'r2-hydrate-'))
  const tarPath = join(tmp, 'workspace.tar.gz')
  try {
    const { url, key } = await presign(cfg, 'GET')
    const present = await getToFile(url, tarPath)
    if (!present) {
      console.log(`[r2-state] no saved workspace at ${key} — starting fresh`)
      return 'fresh'
    }
    const root = await archiveRoot(tarPath)
    await run('tar', ['-xzf', tarPath, '-C', root])
    writeFileSync(stampPath(), '')
    console.log(`[r2-state] hydrated workspace from ${key} (${(statSync(tarPath).size / 1e6).toFixed(1)} MB → ${root})`)
    return 'hydrated'
  } catch (e) {
    console.error('[r2-state] hydrate FAILED — checkpoints must stay off this boot:', (e as Error).message)
    return 'failed'
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** Anything in the archive set newer than the last checkpoint? (One `find`, stops at the first hit.) */
async function dirtySinceLastCheckpoint(members: string[]): Promise<boolean> {
  if (!existsSync(stampPath())) return true
  const { stdout } = await run('find', [...members.map((m) => join(home(), m)), '-newer', stampPath(), '-print', '-quit'])
  return stdout.trim().length > 0
}

let checkpointInFlight = false
/**
 * Tar the workspace and push it. Skipped while one is already running, when
 * there's nothing to archive, and when nothing changed since the last push —
 * gzipping a multi-GB workspace on the voice box every interval regardless
 * would be constant CPU for no new bytes. Returns true on a successful push.
 */
export async function checkpointWorkspace(): Promise<boolean> {
  const cfg = stateSyncConfig()
  if (!cfg) return false
  if (checkpointInFlight) return false
  const members = archiveMembers()
  if (members.length === 0) return false
  checkpointInFlight = true
  try {
    if (!(await dirtySinceLastCheckpoint(members))) return false
    const startedAt = new Date()
    const { size, key } = await putTar(cfg, members)
    // Stamp = when the tar STARTED, so writes that landed mid-archive count as dirty next time.
    writeFileSync(stampPath(), '')
    utimesSync(stampPath(), startedAt, startedAt)
    console.log(`[r2-state] checkpointed workspace to ${key} (${(size / 1e6).toFixed(1)} MB)`)
    return true
  } catch (e) {
    console.error('[r2-state] checkpoint failed:', (e as Error).message)
    return false
  } finally {
    checkpointInFlight = false
  }
}

/**
 * Start periodic checkpoints and flush once on process exit. Returns a stop fn.
 * The interval MUST stay ref'd: the `watch` CLI parks on a never-resolving
 * promise, which holds nothing, so an unref'd timer would leave the event loop
 * empty and `beforeExit` would fire immediately — one checkpoint at boot, then
 * exit, and no periodic checkpoints ever.
 */
export function startWorkspaceCheckpoints(intervalMs = 300_000): () => void {
  if (!stateSyncConfig()) return () => {}
  const timer = setInterval(() => { void checkpointWorkspace() }, intervalMs)
  let flushed = false
  const flush = () => {
    if (flushed) return
    flushed = true
    void checkpointWorkspace()
  }
  process.once('SIGTERM', flush)
  process.once('beforeExit', flush)
  return () => { clearInterval(timer); process.off('SIGTERM', flush); process.off('beforeExit', flush) }
}
