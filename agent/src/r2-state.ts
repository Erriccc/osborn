// Stateless-workspace support: mirror ~/.claude/{projects,skills,session-manifest.json}
// to object storage (Cloudflare R2) instead of a per-user Fly volume.
//
// WHY: the per-user 20–60 GB volume billed 24/7 was the cost driver, and because
// state lived only on the machine, a billing suspension stranded a month of every
// user's sessions. Moving the workspace to object storage makes the machine
// disposable (scale-to-zero, no volume) and the data durable independent of
// compute — the same fix solves both the cost leak and the trapped-data problem.
//
// TRANSPORT — the agent holds NO storage credential. It asks the frontend for a
// short-lived presigned URL scoped to this user's one object
// (GET /api/state/presign, authed by OSBORN_SYNC_TOKEN — the same per-user
// channel that session export/import already uses), then does a plain GET or
// PUT. The bucket key lives only on the frontend host, under
// MACHINE_ENV_DENYLIST, so a machine can reach exactly its owner's workspace
// and nothing else. Forwarding the bucket key to machines would have let any
// user's agent read or overwrite any other user's state.
//
// The archive is the GET /sessions/export layout (`tar -czf - -C ~/.claude
// projects skills`) plus session-manifest.json, so an export tarball seeds a
// workspace unchanged; the export deliberately stays manifest-free because the
// import path merges per session.

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, createWriteStream, createReadStream, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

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

/** A presigned URL for one method on this user's workspace object. */
async function presign(cfg: SyncConfig, method: 'GET' | 'PUT'): Promise<{ url: string; key: string }> {
  const res = await fetch(`${cfg.frontendUrl}/api/state/presign?method=${method}`, {
    headers: { Authorization: `Bearer ${cfg.syncToken}` },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`presign ${method} → ${res.status}`)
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

/**
 * Upload a local file (streamed). Never buffers the tarball: readFileSync caps
 * at 2 GiB and a multi-GB Buffer doubles the machine's memory pressure — a
 * 4.5 GB workspace tars past both. Single PUT, fine to R2's 5 GB limit.
 */
async function putFile(url: string, srcPath: string): Promise<void> {
  const size = statSync(srcPath).size
  const init = {
    method: 'PUT',
    headers: { 'Content-Type': 'application/gzip', 'Content-Length': String(size) },
    body: Readable.toWeb(createReadStream(srcPath)),
    // Node's fetch requires this for a streaming request body.
    duplex: 'half',
  }
  const res = await fetch(url, init as any)
  if (!res.ok) throw new Error(`state PUT → ${res.status} ${await res.text().catch(() => '')}`)
}

const claudeDir = () => join(homedir(), '.claude')
/**
 * What travels in the archive — only members that exist (tar errors otherwise).
 * `session-manifest.json` is the dashboard's session INDEX: without it, /sessions
 * cold-crawls every file (30s+ on a big workspace → dashboard times out → 0
 * sessions). Carrying it means a restarted/migrated machine hydrates the index
 * and serves /sessions in <1s instead of rebuilding it from scratch.
 */
function archiveMembers(): string[] {
  return ['projects', 'skills', 'session-manifest.json'].filter((m) => existsSync(join(claudeDir(), m)))
}

function run(cmd: string, args: string[], tag: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args)
    p.stderr.on('data', (d: Buffer) => console.error(`[r2-state][${tag}]`, d.toString().trim()))
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exit ${code}`))))
  })
}

export type HydrateResult = 'hydrated' | 'fresh' | 'failed'
/**
 * Pull the user's workspace into ~/.claude BEFORE the agent serves.
 * 'fresh' when the user has no saved state yet (404) — a new account, safe to
 * checkpoint from. 'failed' when the store exists but could not be read; the
 * caller MUST NOT start checkpoints in that case, or the first one would push
 * this machine's empty ~/.claude over the user's real workspace. Never throws
 * into boot — the agent still starts on whatever is on disk.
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
    await run('tar', ['-xzf', tarPath, '-C', claudeDir()], 'hydrate')
    console.log(`[r2-state] hydrated workspace from ${key} (${(statSync(tarPath).size / 1e6).toFixed(1)} MB)`)
    return 'hydrated'
  } catch (e) {
    console.error('[r2-state] hydrate FAILED — checkpoints must stay off this boot:', (e as Error).message)
    return 'failed'
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

let checkpointInFlight = false
/**
 * Tar the workspace and push it. Skipped while one is already running and when
 * there's nothing to archive. Returns true on a successful push.
 */
export async function checkpointWorkspace(): Promise<boolean> {
  const cfg = stateSyncConfig()
  if (!cfg) return false
  if (checkpointInFlight) return false
  const members = archiveMembers()
  if (members.length === 0) return false
  checkpointInFlight = true
  const tmp = mkdtempSync(join(tmpdir(), 'r2-checkpoint-'))
  const tarPath = join(tmp, 'workspace.tar.gz')
  try {
    await run('tar', ['-czf', tarPath, '-C', claudeDir(), ...members], 'checkpoint')
    const { url, key } = await presign(cfg, 'PUT')
    await putFile(url, tarPath)
    console.log(`[r2-state] checkpointed workspace to ${key} (${(statSync(tarPath).size / 1e6).toFixed(1)} MB)`)
    return true
  } catch (e) {
    console.error('[r2-state] checkpoint failed:', (e as Error).message)
    return false
  } finally {
    rmSync(tmp, { recursive: true, force: true })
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
export function startWorkspaceCheckpoints(intervalMs = 120_000): () => void {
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
