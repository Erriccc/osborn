// Stateless-workspace support: mirror ~/.claude/{projects,skills} to Cloudflare
// R2 (S3-compatible) instead of a per-user Fly volume.
//
// WHY: the per-user 20–60 GB volume billed 24/7 was the cost driver, and because
// state lived only on the machine, a billing suspension stranded a month of every
// user's sessions. Moving the workspace to object storage makes the machine
// disposable (scale-to-zero, no volume) and the data durable independent of
// compute — the same fix solves both the cost leak and the trapped-data problem.
//
// The archive format is intentionally identical to GET /sessions/export
// (`tar -czf - -C ~/.claude projects skills`), so hydrate/checkpoint and the
// existing export/import paths stay interchangeable.
//
// Auth: R2's S3 API. Access Key ID = the Cloudflare API token id; Secret = the
// SHA-256 of the token value — both supplied as R2_ACCESS_KEY_ID /
// R2_SECRET_ACCESS_KEY so this module never needs the raw Cloudflare token.

import { createHash, createHmac } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, createWriteStream, createReadStream, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

type R2Config = {
  endpoint: string // https://<account>.r2.cloudflarestorage.com
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  region: string
}

/** Full config only if every required value is present; otherwise null (feature off). */
export function r2Config(): R2Config | null {
  const endpoint = (process.env.R2_ENDPOINT || '').trim().replace(/\/+$/, '')
  const bucket = (process.env.R2_BUCKET || '').trim()
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim()
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim()
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null
  return { endpoint, bucket, accessKeyId, secretAccessKey, region: (process.env.R2_REGION || 'auto').trim() }
}

/**
 * The per-user state key. Keyed on the durable user UUID (OSBORN_OWNER_USER_ID)
 * so it survives machine renames and org migrations — the exact failure we just
 * lived through. Falls back to the FLY_APP_NAME identity code; returns null when
 * neither is set (local dev → no remote state).
 */
export function workspaceStateKey(): string | null {
  const owner = (process.env.OSBORN_OWNER_USER_ID || '').trim()
  const id = owner || (process.env.FLY_APP_NAME || '').trim().replace(/^osborn-/, '')
  if (!id) return null
  return `state/${id}/workspace.tar.gz`
}

const UNRESERVED = /[A-Za-z0-9\-._~]/
/** RFC 3986 encoding for an S3 canonical URI path, preserving '/'. */
function encodePath(path: string): string {
  let out = ''
  for (const ch of path) {
    if (ch === '/' || UNRESERVED.test(ch)) out += ch
    else for (const b of Buffer.from(ch, 'utf8')) out += '%' + b.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest()
}
function sha256hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

/** Build the SigV4 Authorization header + required amz headers for one request. */
function signedHeaders(
  cfg: R2Config,
  method: string,
  key: string,
  payloadHash: string,
): Record<string, string> {
  const host = new URL(cfg.endpoint).host
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '') // YYYYMMDDTHHMMSSZ
  const dateStamp = amzDate.slice(0, 8)
  const canonicalUri = encodePath(`/${cfg.bucket}/${key}`)
  const canonicalHeaders =
    `host:${host}\n` + `x-amz-content-sha256:${payloadHash}\n` + `x-amz-date:${amzDate}\n`
  const signedHdrs = 'host;x-amz-content-sha256;x-amz-date'
  const canonicalRequest = [method, canonicalUri, '', canonicalHeaders, signedHdrs, payloadHash].join('\n')
  const scope = `${dateStamp}/${cfg.region}/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n')
  const kDate = hmac('AWS4' + cfg.secretAccessKey, dateStamp)
  const kRegion = hmac(kDate, cfg.region)
  const kService = hmac(kRegion, 's3')
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex')
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHdrs}, Signature=${signature}`
  return { Authorization: authorization, 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash }
}

function objectUrl(cfg: R2Config, key: string): string {
  return `${cfg.endpoint}/${cfg.bucket}/${encodePath(key).replace(/^\//, '')}`
}

/** True if the object exists (HEAD 200), false on 404; throws on other errors. */
async function r2Head(cfg: R2Config, key: string): Promise<boolean> {
  const emptyHash = sha256hex('')
  const res = await fetch(objectUrl(cfg, key), { method: 'HEAD', headers: signedHeaders(cfg, 'HEAD', key, emptyHash) })
  if (res.status === 200) return true
  if (res.status === 404) return false
  throw new Error(`R2 HEAD ${key} → ${res.status}`)
}

/** Download an object to a local file (streamed). Returns false if absent (404). */
async function r2GetToFile(cfg: R2Config, key: string, destPath: string): Promise<boolean> {
  const emptyHash = sha256hex('')
  const res = await fetch(objectUrl(cfg, key), { method: 'GET', headers: signedHeaders(cfg, 'GET', key, emptyHash) })
  if (res.status === 404) return false
  if (!res.ok || !res.body) throw new Error(`R2 GET ${key} → ${res.status}`)
  await new Promise<void>((resolve, reject) => {
    const out = createWriteStream(destPath)
    Readable.fromWeb(res.body as any).pipe(out)
    out.on('finish', () => resolve())
    out.on('error', reject)
  })
  return true
}

/** sha256 of a file computed by streaming — never loads it into memory. */
function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk) => h.update(chunk))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject)
  })
}

/**
 * Upload a local file as an object (single PUT; fine up to S3's 5 GB limit).
 * Hash and body are both STREAMED: readFileSync caps at 2 GiB
 * (ERR_FS_FILE_TOO_LARGE) and a multi-GB Buffer would double the machine's
 * memory pressure — a 4.5 GB workspace tars past both. SigV4 needs the full
 * payload hash up front, so the file is read twice (hash pass, then send),
 * which is cheap next to holding it in RAM.
 */
async function r2PutFile(cfg: R2Config, key: string, srcPath: string): Promise<void> {
  const payloadHash = await sha256File(srcPath)
  const size = statSync(srcPath).size
  const init = {
    method: 'PUT',
    headers: {
      ...signedHeaders(cfg, 'PUT', key, payloadHash),
      'Content-Type': 'application/gzip',
      'Content-Length': String(size),
    },
    body: Readable.toWeb(createReadStream(srcPath)),
    // Node's fetch requires this for a streaming request body.
    duplex: 'half',
  }
  const res = await fetch(objectUrl(cfg, key), init as any)
  if (!res.ok) throw new Error(`R2 PUT ${key} → ${res.status} ${await res.text().catch(() => '')}`)
}

const claudeDir = () => join(homedir(), '.claude')
/**
 * What travels in the archive — only members that exist (tar errors otherwise).
 * `session-manifest.json` is the dashboard's session INDEX: without it, /sessions
 * cold-crawls every file (30s+ on a big workspace → dashboard times out → 0
 * sessions). Carrying it in R2 means a restarted/migrated machine hydrates the
 * index and serves /sessions in <1s instead of rebuilding it from scratch.
 */
function archiveMembers(): string[] {
  return ['projects', 'skills', 'session-manifest.json'].filter((m) => existsSync(join(claudeDir(), m)))
}

/**
 * Pull the user's workspace from R2 into ~/.claude BEFORE the agent serves.
 * No-op (returns false) when R2 isn't configured, there's no identity, or the
 * user has no saved state yet (fresh account). Never throws into boot — a sync
 * store that's briefly unreachable must not brick the machine; it logs and the
 * agent starts on whatever is on disk.
 */
export async function hydrateWorkspace(): Promise<boolean> {
  const cfg = r2Config()
  const key = workspaceStateKey()
  if (!cfg || !key) return false
  try {
    const tmp = mkdtempSync(join(tmpdir(), 'r2-hydrate-'))
    const tarPath = join(tmp, 'workspace.tar.gz')
    const present = await r2GetToFile(cfg, key, tarPath)
    if (!present) {
      rmSync(tmp, { recursive: true, force: true })
      console.log(`[r2-state] no saved workspace for ${key} — starting fresh`)
      return false
    }
    await new Promise<void>((resolve, reject) => {
      const tar = spawn('tar', ['-xzf', tarPath, '-C', claudeDir()])
      tar.stderr.on('data', (d: Buffer) => console.error('[r2-state][hydrate]', d.toString().trim()))
      tar.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exit ${code}`))))
    })
    const mb = (statSync(tarPath).size / 1e6).toFixed(1)
    rmSync(tmp, { recursive: true, force: true })
    console.log(`[r2-state] hydrated workspace from ${key} (${mb} MB)`)
    return true
  } catch (e) {
    console.error('[r2-state] hydrate failed (continuing on local disk):', (e as Error).message)
    return false
  }
}

let checkpointInFlight = false
/**
 * Tar ~/.claude/{projects,skills} and push to R2. Skipped while one is already
 * running and when there's nothing to archive. Returns true on a successful push.
 */
export async function checkpointWorkspace(): Promise<boolean> {
  const cfg = r2Config()
  const key = workspaceStateKey()
  if (!cfg || !key) return false
  if (checkpointInFlight) return false
  const members = archiveMembers()
  if (members.length === 0) return false
  checkpointInFlight = true
  const tmp = mkdtempSync(join(tmpdir(), 'r2-checkpoint-'))
  const tarPath = join(tmp, 'workspace.tar.gz')
  try {
    await new Promise<void>((resolve, reject) => {
      const tar = spawn('tar', ['-czf', tarPath, '-C', claudeDir(), ...members])
      tar.stderr.on('data', (d: Buffer) => console.error('[r2-state][checkpoint]', d.toString().trim()))
      tar.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exit ${code}`))))
    })
    await r2PutFile(cfg, key, tarPath)
    const mb = (statSync(tarPath).size / 1e6).toFixed(1)
    console.log(`[r2-state] checkpointed workspace to ${key} (${mb} MB)`)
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
 * The interval is a floor on data-loss window; a final checkpoint on SIGTERM
 * (how Fly/containers ask a machine to stop) captures work since the last tick.
 */
export function startWorkspaceCheckpoints(intervalMs = 120_000): () => void {
  if (!r2Config() || !workspaceStateKey()) return () => {}
  // The interval MUST stay ref'd: the `watch` CLI parks on a never-resolving
  // promise, which holds nothing, so an unref'd timer would leave the event
  // loop empty and `beforeExit` would fire immediately — one checkpoint at
  // boot, then exit, and no periodic checkpoints ever. Verified by repro.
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
