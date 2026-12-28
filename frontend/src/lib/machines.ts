/**
 * machines.ts — Fly.io Machines per-user sandbox provisioning (server-side only)
 *
 * Parallel alternative to sprites.ts. Same exported interface, different backend.
 * Uses the Fly Machines API at https://api.machines.dev for per-user isolated
 * Fly apps, each running a single osborn agent machine.
 *
 * Key differences from Sprites:-
 *  - One Fly app per user (app name = osborn-{userId-slug})
 *  - Public URL: https://{app_name}.fly.dev (stable, no auth wall)
 *  - Suspend/resume via Fly CRIU (~300ms) — process state fully preserved
 *  - Auto-suspend: concurrency-based (not 30s timer) — machine stays up during active sessions
 *  - No filesystem API — bootstrap via Docker image CMD
 *  - Requires FLY_API_TOKEN (org-scoped), FLY_ORG_SLUG, FLY_SANDBOX_IMAGE env vars
 *  - IP allocation uses Fly Machines REST API (POST /v1/apps/{app}/ip_assignments)
 *
 * Env vars required in frontend/.env.local:
 *   FLY_API_TOKEN=<fly tokens org --name "osborn-provisioner">
 *   FLY_ORG_SLUG=<your org slug, e.g. "personal">
 *   FLY_SANDBOX_IMAGE=registry.fly.io/osborn-sandbox/agent:latest
 */

import { forwardHostEnv, livekitRoom, publicFrontendUrl, stripDeniedMachineEnv } from './platform-env'
import { volumeSyncProblem, type VolumeSyncStatus } from './volume-sync'
import { planVolumeGrow } from './volume-grow'

// ─────────────────────────────────────────
// Types
// ─────────────────────────────────────────

export interface SandboxInfo {
  id: string
  status: 'creating' | 'running' | 'sleeping' | 'stopped' | 'archived' | 'error'
  previewUrl?: string
  userId: string
  createdAt: string
  error?: string
}

interface FlyMachine {
  id: string
  name: string
  state: 'created' | 'starting' | 'started' | 'stopping' | 'stopped' | 'suspending' | 'suspended' | 'destroying' | 'destroyed'
  region: string
  image_ref?: { registry: string; repository: string; tag: string }
  created_at: string
  updated_at: string
  events?: { type: string; status?: string; timestamp: number }[]
  config?: { env?: Record<string, string>; image?: string; services?: unknown[]; [key: string]: unknown }
}

interface FlyApp {
  id: string
  name: string
  status: string
  hostname: string
}

// ─────────────────────────────────────────
// Config
// ─────────────────────────────────────────

const FLY_API_BASE = 'https://api.machines.dev'
const OSBORN_HTTP_PORT = 8741
const NPM_REGISTRY = 'https://registry.npmjs.org'

function getApiToken(): string {
  const token = process.env.FLY_API_TOKEN
  if (!token) throw new Error('FLY_API_TOKEN not configured')
  return token
}

export function getOrgSlug(): string {
  return process.env.FLY_ORG_SLUG || 'personal'
}

/**
 * Build the sandbox image URL.
 *
 * When `version` is supplied (e.g. "0.9.24"), pin the tag explicitly. This
 * is what `updateOsborn` uses: every upgrade points at a version-tagged
 * digest in the Fly registry, so we never depend on `:latest` (which
 * `fly deploy --image-label` does NOT move automatically — leaving the
 * dashboard "Update" button silently re-installing whatever stale digest
 * happens to be sitting at `:latest`).
 *
 * When called with no argument, fall back to `FLY_SANDBOX_IMAGE` (or the
 * default `:latest` URL). This path is only used by `createSandbox` for
 * fresh provisioning where we haven't resolved the npm-latest version yet
 * — and even there, the bootstrap installs `osborn@latest` from npm at
 * boot, so the image's pinned osborn version is just a starting point.
 */
function getSandboxImage(version?: string): string {
  if (version) {
    // Repository host + path are stable; only the tag changes. Use the
    // configured env var as the source so tests / non-prod can override
    // the registry path, while still flipping the tag to the explicit
    // version we just resolved.
    const base = process.env.FLY_SANDBOX_IMAGE || 'registry.fly.io/osborn-sandbox/agent:latest'
    return sandboxImageWithTag(base, version)
  }
  return process.env.FLY_SANDBOX_IMAGE || 'registry.fly.io/osborn-sandbox/agent:latest'
}

/**
 * Stateless (R2-backed) provisioning: no per-user volume. On when
 * FLY_SANDBOX_STATELESS=1. The entrypoint hydrates ~/.claude from the state
 * store on boot and checkpoints back, so the machine needs no persistent disk.
 * The machine holds no storage credential — it fetches per-user presigned URLs
 * from /api/state/presign with its own OSBORN_SYNC_TOKEN (see r2-presign.ts).
 */
function isStatelessSandbox(): boolean {
  return process.env.FLY_SANDBOX_STATELESS === '1'
}

/**
 * Split an image reference into registry host and repository, tolerating the
 * shapes FLY_SANDBOX_IMAGE has had: `host/repo:tag`, `host/repo` (no tag),
 * `host/repo@sha256:…`, `host:5000/repo:tag`, and stray whitespace. Pure.
 */
export function parseImageRef(ref: string): { host: string; repo: string } | null {
  const clean = ref.trim().replace(/@sha256:[0-9a-f]+$/i, '')
  const slash = clean.indexOf('/')
  if (slash <= 0) return null
  const host = clean.slice(0, slash)
  // A tag is a `:…` after the LAST slash (a `:` before it is a registry port).
  const repo = clean.slice(slash + 1).replace(/:[^/:]+$/, '')
  return host && repo ? { host, repo } : null
}

/** `ref` re-pointed at `version`, whatever tag/digest (or none) it carried. Pure. */
export function sandboxImageWithTag(ref: string, version: string): string {
  const p = parseImageRef(ref)
  return p ? `${p.host}/${p.repo}:${version}` : ref
}

/** `[major, minor, patch]` of a plain `x.y.z` string, else null. Pure — exported for reuse/tests. */
export function parseVersion(v: unknown): [number, number, number] | null {
  const m = typeof v === 'string' ? /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim()) : null
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}
const cmpVersion = (a: [number, number, number], b: [number, number, number]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/**
 * Highest plain `x.y.z` tag in a registry tag list, or null when there is none.
 * With `ceiling` (the version npm calls latest), tags ABOVE it are ignored, so
 * a mislabelled or half-released build can never be handed to new sign-ups.
 * Pure — exported for tests. Ignores `latest`, pre-release and non-version tags.
 */
export function pickNewestVersionTag(tags: readonly unknown[], ceiling?: string | null): string | null {
  const cap = ceiling ? parseVersion(ceiling) : null
  let best: [number, number, number] | null = null
  for (const t of tags) {
    const v = parseVersion(t)
    if (!v || (cap && cmpVersion(v, cap) > 0)) continue
    if (!best || cmpVersion(v, best) > 0) best = v
  }
  return best ? best.join('.') : null
}

let newestImageCache: { image: string; at: number; ttl: number } | null = null
/** Test hook: forget the cached lookup. */
export function resetNewestSandboxImageCache(): void { newestImageCache = null }

/**
 * The image a NEW machine (fresh create, or a warm-pool spare being claimed)
 * should run: the newest version-tagged build in the sandbox registry that npm
 * also calls released, pinned by tag.
 *
 * Why not FLY_SANDBOX_IMAGE as-is: it is `...:latest`, and the manual release
 * path (`fly deploy --image-label X.Y.Z`) never moves `:latest`. On 2026-11-12
 * `:latest` was 0.9.272 while existing machines ran 0.9.277, so every brand-new
 * account was provisioned five releases behind — without the no-Claude fallback
 * (first released in 0.9.275) — and sat on "Connecting" at a mandatory Claude
 * sign-in (#87). Existing machines were fine, which is why nobody noticed.
 *
 * Never throws. Any failure (registry down, bad token, nothing eligible) falls
 * back to the configured image and is cached briefly, so an outage degrades to
 * the old behaviour instead of adding a timeout to every sign-up.
 */
export async function resolveNewestSandboxImage(now: number = Date.now()): Promise<string> {
  const fallback = getSandboxImage().trim()
  if (newestImageCache && now - newestImageCache.at < newestImageCache.ttl) return newestImageCache.image
  const settle = (image: string, ttl: number) => { newestImageCache = { image, at: now, ttl }; return image }
  try {
    const ref = parseImageRef(fallback)
    const token = (process.env.FLY_API_TOKEN || '').trim()
    if (!ref || !token) return settle(fallback, 60_000)
    const res = await fetch(`https://${ref.host}/v2/${ref.repo}/tags/list?n=1000`, {
      headers: { Authorization: `Basic ${Buffer.from(`x:${token}`).toString('base64')}` },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) { console.warn(`[machines] newest-image lookup HTTP ${res.status} — using ${fallback}`); return settle(fallback, 60_000) }
    const body = (await res.json()) as { tags?: unknown[] }
    // Ceiling = what npm calls latest. If npm can't be reached, take the newest
    // tag as-is rather than fall back to a `:latest` known to go stale.
    const ceiling = await resolveOsbornLatest().catch(() => null)
    const newest = pickNewestVersionTag(Array.isArray(body.tags) ? body.tags : [], ceiling)
    if (!newest) { console.warn(`[machines] no released version tag in registry — using ${fallback}`); return settle(fallback, 60_000) }
    return settle(sandboxImageWithTag(fallback, newest), 5 * 60_000)
  } catch (err) {
    console.warn(`[machines] newest-image lookup failed (${(err as Error).message}) — using ${fallback}`)
    return settle(fallback, 60_000)
  }
}

export function isMachinesConfigured(): boolean {
  return !!process.env.FLY_API_TOKEN
}

function appNameFromUserId(userId: string): string {
  const slug = userId.substring(0, 12).toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/^-+|-+$/g, '')
  return `osborn-${slug}`
}

function mapMachineState(state: string): SandboxInfo['status'] {
  if (state === 'started') return 'running'
  if (state === 'suspended') return 'sleeping'
  if (state === 'stopped' || state === 'stopping') return 'stopped'
  if (state === 'creating' || state === 'starting') return 'creating'
  return 'error'
}

// ─────────────────────────────────────────
// Raw API helpers
// ─────────────────────────────────────────

/** One Fly Machines call that reports the status instead of throwing; `token` overrides FLY_API_TOKEN (org migration). */
export async function flyRequest(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH',
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; data: any }> {
  const res = await fetch(`${FLY_API_BASE}${path}`, {
    method,
    headers: {
      'Authorization': `Bearer ${token ?? getApiToken()}`,
      'Content-Type': 'application/json',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    ...(token ? { signal: AbortSignal.timeout(180_000) } : {}),
  })
  const text = await res.text()
  let data: any = text
  try { data = JSON.parse(text) } catch { /* keep text */ }
  return { status: res.status, data }
}

async function api<T = unknown>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH',
  path: string,
  body?: unknown,
): Promise<T> {
  const { status, data } = await flyRequest(method, path, body)
  if (status < 200 || status >= 300) {
    const text = typeof data === 'string' ? data : JSON.stringify(data)
    throw new Error(`Fly API ${method} ${path} → ${status}: ${text.substring(0, 300)}`)
  }
  if (status === 204 || typeof data === 'string') return null as T
  return data as T
}

/**
 * Wait for a machine to reach a target state by polling the wait endpoint.
 * Fly's /wait endpoint long-polls until the state is reached or timeout.
 */
async function waitForMachineState(
  appName: string,
  machineId: string,
  targetState: string,
  timeoutSec = 60,
): Promise<boolean> {
  // Fly's /wait long-polls until state is reached OR timeout. 200 = reached;
  // 408/504 = timeout (state not reached). Previously this function returned
  // `true` on ANY fetch resolution, masking timeouts as success — callers then
  // declared updates done while machines were still in 'replacing' state. Now
  // we check the status code AND verify the current machine state with a
  // follow-up GET as a tiebreaker (Fly occasionally returns 200 even for
  // mismatched state during fast transitions).
  try {
    const res = await fetch(
      `${FLY_API_BASE}/v1/apps/${appName}/machines/${machineId}/wait?state=${targetState}&timeout=${timeoutSec}`,
      {
        headers: { 'Authorization': `Bearer ${getApiToken()}` },
        signal: AbortSignal.timeout((timeoutSec + 5) * 1000),
      },
    )
    if (!res.ok) {
      console.warn(`[machines] waitForMachineState(${targetState}) HTTP ${res.status} — state not reached`)
      return false
    }
    // Confirm the current state actually matches what we waited for.
    try {
      const m = await api<{ state?: string }>('GET', `/v1/apps/${appName}/machines/${machineId}`)
      if (m?.state !== targetState) {
        console.warn(`[machines] waitForMachineState(${targetState}) returned 200 but actual state=${m?.state}`)
        return false
      }
    } catch {
      // GET probe failed — trust the 200 from /wait
    }
    return true
  } catch (err) {
    console.warn(`[machines] waitForMachineState(${targetState}) failed: ${(err as Error).message}`)
    return false
  }
}

/**
 * Poll machine state via GET until it leaves a transitional state (e.g. "replacing").
 * Returns the final state, or null on timeout / error. Used after a config PATCH:
 * the Fly `/wait?state=...` endpoint refuses (HTTP 400) when the post-replace
 * target state is ambiguous (replaced-from-stopped lands in stopped, not started),
 * so we poll directly and let the caller decide what to do with the resolved state.
 */
async function waitForReplacementComplete(
  appName: string,
  machineId: string,
  timeoutSec = 120,
): Promise<string | null> {
  const deadline = Date.now() + timeoutSec * 1000
  while (Date.now() < deadline) {
    try {
      const m = await api<{ state?: string }>('GET', `/v1/apps/${appName}/machines/${machineId}`)
      const state = m?.state
      if (state && state !== 'replacing' && state !== 'creating') {
        return state
      }
    } catch (err) {
      console.warn(`[machines] waitForReplacementComplete poll failed: ${(err as Error).message}`)
    }
    await new Promise(r => setTimeout(r, 2000))
  }
  console.warn(`[machines] waitForReplacementComplete timed out after ${timeoutSec}s`)
  return null
}

/**
 * After a config POST: wait up to 300s for the replacement to settle, then
 * start the machine (or, when it came back started, wait for /health).
 * 'unsettled' when it did not settle in time.
 */
async function startAfterReplace(
  appName: string,
  machine: FlyMachine,
  userId: string,
  what: string,
): Promise<SandboxInfo | null | 'unsettled'> {
  const settled = await waitForReplacementComplete(appName, machine.id, 300)
  if (!settled) return 'unsettled'
  console.log(`[machines] ${what}: replacement settled in state=${settled}`)
  if (settled !== 'started') return startSandbox(appName, userId)
  const previewUrl = `https://${appName}.fly.dev`
  const healthy = await waitForHealth(previewUrl, 30)
  return {
    id: appName,
    status: healthy ? 'running' : 'error',
    previewUrl,
    userId,
    createdAt: machine.created_at,
    ...(healthy ? {} : { error: `Agent did not pass health check after ${what}` }),
  }
}

/** Up after startAfterReplace: a failed start (null) or a slow boot can still answer /health later. */
async function cameUpAfterReplace(appName: string, info: SandboxInfo | null): Promise<boolean> {
  return info?.status === 'running' || waitForHealth(`https://${appName}.fly.dev`, 60)
}

/**
 * Poll the agent's /health endpoint until it returns 200.
 */
export async function waitForHealth(previewUrl: string, maxAttempts = 30): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const res = await fetch(`${previewUrl}/health`, {
        signal: AbortSignal.timeout(4000),
      })
      if (res.ok) return true
    } catch {
      // Expected while agent is starting
    }
    await new Promise(r => setTimeout(r, 2000))
  }
  return false
}

/**
 * Get the first machine in a Fly app. Returns null if no machines, and on a
 * failed list unless `throwOnError` (a caller that reads null as 'stopped').
 */
async function getFirstMachine(appName: string, throwOnError = false): Promise<FlyMachine | null> {
  try {
    const machines = await api<FlyMachine[]>('GET', `/v1/apps/${appName}/machines`)
    return machines?.[0] ?? null
  } catch (err) {
    if (throwOnError) throw err
    return null
  }
}

/**
 * A user's machine as Fly reports it right now, for the admin view: its status (as findUserSandbox
 * maps it) and the time of its latest start or exit. Null when Fly cannot be read, so the caller
 * keeps the stored value.
 */
export async function readMachineActivity(appName: string): Promise<{ status: SandboxInfo['status']; lastEventAt: number; version: string | null } | null> {
  const machine = await getFirstMachine(appName)
  if (!machine) return null
  const lastEventAt = Math.max(0, ...(machine.events ?? []).filter((e) => e.type === 'start' || e.type === 'exit').map((e) => e.timestamp))
  // The configured image tag (`…/repo:0.9.302`) is the version the machine boots. Read from the
  // SAME machine object — no extra Fly call and no /health probe, so a stopped machine is NOT woken.
  return { status: mapMachineState(machine.state), lastEventAt, version: imageVersionFromRef((machine.config as { image?: string } | undefined)?.image) }
}

/** The `x.y.z` version from an image ref (`…/repo:0.9.302[@sha256:…]`), or null for `latest`/no tag. Pure — exported for tests. */
export function imageVersionFromRef(image: string | null | undefined): string | null {
  if (!image) return null
  const tag = image.split('@', 1)[0].split(':').pop() ?? ''
  return parseVersion(tag) ? tag : null
}

/**
 * Allocate a shared IPv4 for a Fly app via the Fly Machines REST API.
 * Required for the app to be reachable at {app_name}.fly.dev.
 * Returns true on success.
 */
async function allocateIp(appName: string): Promise<boolean> {
  try {
    const res = await fetch(`https://api.machines.dev/v1/apps/${appName}/ip_assignments`, {
      method: 'POST',
      headers: {
        'Authorization': `FlyV1 ${getApiToken()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ type: 'shared_v4' }),
    })
    if (!res.ok) {
      const text = await res.text()
      console.error(`[machines] IP allocation failed for ${appName}: HTTP ${res.status} — ${text}`)
      return false
    }
    return true
  } catch (err) {
    console.error(`[machines] IP allocation error for ${appName}:`, err)
    return false
  }
}

/**
 * Get platform env vars to inject into every machine.
 */
function getPlatformEnvVars(userId: string, syncToken?: string): Record<string, string> {
  // NOTE: HOME and OSBORN_CWD are deliberately NOT set here.
  // The image's Dockerfile ENV sets HOME=/workspace and OSBORN_CWD=/workspace
  // so the entire home dir (Claude OAuth, sessions, skills, gh/ssh/git config,
  // npm cache) lives on the persistent volume. If we set HOME here at the
  // machine-config level, it would OVERRIDE the image default — and any stale
  // value (e.g. an old HOME=/root from earlier provisioning) would silently win,
  // sending writes to the ephemeral overlay → data loss on restart. So we leave
  // HOME unset in machine config and let the image default take effect.
  // updateOsbornImpl additionally STRIPS HOME from existing machine configs on
  // image-swap, so machines provisioned before this change get corrected too.
  const appName = appNameFromUserId(userId)
  // Backend-specific literals stay here (port, dev-routing). The forwarded
  // host-env key set now comes from platform-env.ts (single source of truth) —
  // see forwardHostEnv(). This replaces the drifted per-backend forwardKeys array.
  const envVars: Record<string, string> = {
    OSBORN_API_PORT: String(OSBORN_HTTP_PORT),
    LIVEKIT_ROOM: livekitRoom(userId),
    // Machine owner: the agent only lets a participant whose signed token
    // metadata userId matches this take control (agent data-sender-auth.ts).
    // Pool spares carry a placeholder until repointAndStartSandbox re-bakes it.
    OSBORN_OWNER_USER_ID: userId,
    // Wildcard subdomain dev routing: PORT-APPNAME.dev.voice-native.com → localhost:PORT
    // Empty string disables the feature on machines that predate this env var.
    DEV_DOMAIN: process.env.DEV_DOMAIN || 'dev.voice-native.com',
    DEV_APP_NAME: appName,
    ...forwardHostEnv(),
  }
  // Per-user sync token — authorises the machine's osborn agent for the
  // dashboard's authed endpoints (session export/import AND the /secrets
  // key-management API, whose auth is REQUIRED). Baked into machine config on
  // create and re-forwarded on every image-swap update. Mirrors sprites.ts.
  if (syncToken) {
    envVars.OSBORN_SYNC_TOKEN = syncToken
  }
  // Same as sprites.ts: the stateless workspace sync asks
  // `${OSBORN_FRONTEND_URL}/api/state/presign` for its per-user URL.
  const frontendUrl = publicFrontendUrl()
  if (frontendUrl) {
    envVars.OSBORN_FRONTEND_URL = frontendUrl
  }
  return envVars
}

// ─────────────────────────────────────────
// Public API
// ─────────────────────────────────────────

/**
 * Create a new Fly Machines sandbox for a user.
 *
 * Flow:
 *  1. Create Fly app (osborn-{userId-slug})
 *  2. Allocate shared IPv4 via flyctl
 *  3. Create a Fly volume for persistent storage
 *  4. Create a machine with the pre-built osborn Docker image
 *  5. Wait for machine to reach 'started' state
 *  6. Poll /health until agent responds
 *  7. Return SandboxInfo
 *
 * Autostop policy: DEFAULTS TO `'off'` — machines stay running until WE
 * explicitly call stopSandbox(). This is intentional: we want full manual
 * control over lifecycle so unexpected wakes / cold-start delays / suspend-
 * related bugs don't surprise users. The dashboard (or any keepalive watcher)
 * is responsible for calling /api/sandbox `stop` when the user goes idle.
 * Caller can opt in to Fly-managed autostop by passing `autostopMode: 'stop'`.
 *
 * @param options.autostopMode - 'off' (default, manual lifecycle) or 'stop' (Fly-managed cold stop/start)
 * @param options.sourceSnapshotId - Optional Fly volume snapshot ID to provision the volume FROM.
 *   When set, the new user's volume comes up pre-seeded with everything in the snapshot —
 *   typically a "golden" snapshot baked by the build pipeline containing the chroot skeleton,
 *   seeded /etc, and default skills. Drops first-boot from ~60-90s to ~15-20s for new users.
 *   When unset, the volume is created empty and the entrypoint does the full first-boot seed
 *   (existing behavior).
 */
export async function createSandbox(userId: string, options?: { autostopMode?: 'off' | 'stop'; sourceSnapshotId?: string; syncToken?: string }): Promise<SandboxInfo> {
  if (!isMachinesConfigured()) {
    return { id: '', status: 'error', userId, createdAt: new Date().toISOString(), error: 'FLY_API_TOKEN not configured' }
  }
  return createSandboxRaw(appNameFromUserId(userId), userId, options)
}

/**
 * Provision a Fly app + volume + machine with an EXPLICIT app name (the pool
 * uses `osborn-pool-*` names, not the deterministic per-user name). This is
 * createSandbox's machinery, factored out so machine-pool.ts can pre-provision
 * machines that have no owner yet. Public createSandbox() signature is
 * unchanged — it just delegates here with the deterministic name.
 *
 * No DB writes happen here (instances rows are written by the API route for
 * real users, and by the pool for pool machines) — so reusing this for pool
 * provisioning cannot create phantom instances rows.
 */
export async function createSandboxRaw(
  appName: string,
  userId: string,
  options?: { autostopMode?: 'off' | 'stop'; sourceSnapshotId?: string; syncToken?: string },
  opts?: { skipHealthWait?: boolean },
): Promise<SandboxInfo> {
  const previewUrl = `https://${appName}.fly.dev`
  console.log(`[machines] Creating sandbox "${appName}" for user ${userId}...`)

  try {
    // Step 1: Create Fly app
    try {
      await api('POST', '/v1/apps', { app_name: appName, org_slug: getOrgSlug() })
      console.log(`[machines] App created: ${appName}`)
    } catch (err) {
      const msg = (err as Error).message
      if (!msg.includes('already exists') && !msg.includes('409')) throw err
      console.log(`[machines] App ${appName} already exists — continuing...`)
    }

    // Step 2: Allocate shared IP (required for fly.dev URL routing)
    await allocateIp(appName)

    // Step 3: Create volume for persistent workspace + credentials.
    // Stateless (R2-backed) sandboxes carry no volume — the entrypoint hydrates
    // ~/.claude from R2 and checkpoints back, so the disk is ephemeral.
    let volumeId: string | undefined
    if (isStatelessSandbox()) {
      console.log(`[machines] Stateless sandbox — skipping volume (workspace lives in R2)`)
    } else try {
      const vol = await api<{ id: string }>('POST', `/v1/apps/${appName}/volumes`, {
        name: 'workspace',
        region: process.env.FLY_REGION || 'iad',
        // 30GB (#429): HOME, npm prefix and caches live here and only grow; an existing 30GB volume filled and broke an update.
        size_gb: 30,
        encrypted: true,
        // Optional: provision from a "golden snapshot" so first boot is fast
        // (~15-20s vs ~60-90s for empty volume). Build pipeline produces this
        // snapshot and exposes its ID via FLY_GOLDEN_SNAPSHOT_ID env. Caller
        // threads it through options.sourceSnapshotId. When unset, the volume
        // comes up empty and the entrypoint does the full first-boot seed.
        ...(options?.sourceSnapshotId ? { snapshot_id: options.sourceSnapshotId } : {}),
      })
      volumeId = vol.id
      console.log(`[machines] Volume created: ${vol.id}${options?.sourceSnapshotId ? ` (from snapshot ${options.sourceSnapshotId})` : ' (empty)'}`)
    } catch (err) {
      console.warn(`[machines] Volume creation failed (may already exist): ${(err as Error).message}`)
      // Try to get existing volume
      try {
        const vols = await api<{ id: string }[]>('GET', `/v1/apps/${appName}/volumes`)
        volumeId = vols?.[0]?.id
      } catch { /* ignore */ }
    }

    // Step 4: Create machine
    const envVars = getPlatformEnvVars(userId, options?.syncToken)
    // Stateless: use the configured image verbatim. resolveNewestSandboxImage
    // swaps the tag for the newest *semver* tag, and a `stateless-*` tag never
    // parses as a version — so it would silently select the volume image, and
    // a volume-less machine would boot with HOME on the ephemeral overlay and
    // no R2 sync: every session lost on stop.
    const sandboxImage = isStatelessSandbox() ? getSandboxImage() : await resolveNewestSandboxImage()
    console.log(`[machines] createSandbox image: ${sandboxImage}`)
    const machineConfig: Record<string, unknown> = {
      image: sandboxImage,
      init: { exec: ['/entrypoint.sh'] },
      env: envVars,
      // performance-2x: 2 dedicated vCPUs + 8GB RAM.
      // 2026-06-02: bumped from 1vCPU/2GB → 2vCPU/4GB after production thrash
      //   (RAM→41MiB available, disk I/O 100% throttled, STT unresponsive).
      // 2026-08-25: bumped from 4GB → 8GB — starting the dev server during an
      //   active session consumed enough RAM to starve the voice loop. 8GB gives
      //   full headroom for osborn + concurrent Claude Code sub-agents + a
      //   Next.js dev server compile without swap pressure. (6GB was an interim
      //   step; went straight to 8GB as the natural top of the 2-vCPU tier.)
      //   Existing machines updated to 8192MB to match.
      guest: { cpu_kind: 'performance', cpus: 2, memory_mb: 8192 },
      services: [{
        protocol: 'tcp',
        internal_port: OSBORN_HTTP_PORT,
        ports: [
          { port: 443, handlers: ['tls', 'http'] },
          { port: 80, handlers: ['http'], force_https: true },
        ],
        // Manual lifecycle by default — see createSandbox doc for rationale.
        // Frontend/server explicitly calls stopSandbox() when user goes idle.
        autostop: options?.autostopMode ?? 'off',
        autostart: true,
        concurrency: { type: 'connections', soft_limit: 5, hard_limit: 10 },
      }],
      metadata: { userId, app: 'osborn' },
      restart: { policy: 'on-failure', max_retries: 3 },
      auto_destroy: false,
    }

    if (volumeId) {
      machineConfig.mounts = [{ volume: volumeId, path: '/workspace' }]
    }

    const machine = await api<FlyMachine>('POST', `/v1/apps/${appName}/machines`, {
      name: 'osborn-agent',
      region: process.env.FLY_REGION || 'iad',
      config: machineConfig,
    })
    console.log(`[machines] Machine created: ${machine.id} (state: ${machine.state})`)

    // Step 5: Wait for machine to start
    const started = await waitForMachineState(appName, machine.id, 'started', 120)
    if (!started) {
      console.warn(`[machines] Machine ${machine.id} did not reach started state within 120s`)
    }

    // Step 6: Poll /health (skippable for pool provisioning — the machine gets
    // cold-stopped right after anyway; the state wait above already proves it boots)
    let healthy: boolean
    if (opts?.skipHealthWait) {
      healthy = true
    } else {
      console.log(`[machines] Waiting for agent health at ${previewUrl}/health...`)
      healthy = await waitForHealth(previewUrl, 60) // 60 × 2s = 2min
      if (!healthy) {
        console.warn(`[machines] Agent did not become healthy within 2 minutes`)
      }
    }

    return {
      id: appName,
      status: healthy ? 'running' : 'error',
      previewUrl,
      userId,
      createdAt: new Date().toISOString(),
      ...(healthy ? {} : { error: 'Agent did not pass health check after creation' }),
    }
  } catch (err) {
    const msg = (err as Error).message
    console.error(`[machines] Sandbox creation failed: ${msg}`)
    return { id: appName, status: 'error', userId, createdAt: new Date().toISOString(), error: msg }
  }
}

/**
 * Find an existing sandbox for a user.
 *
 * `knownSandboxId` (typically from Supabase `instances.sandbox_id`) is the
 * authoritative source — honor it when provided. Fall back to deterministic
 * naming only when Supabase has no record (legacy users provisioned before
 * row creation, or first-time provision-lookup race).
 *
 * Earlier versions of this function ignored `knownSandboxId` with a "deterministic
 * from userId" comment. That assumption silently broke any user whose stored
 * sandbox name differed from the derived one — for example after a manual
 * provisioning script used a timestamped name, or if Fly app naming evolves
 * to add a suffix (as sprites already does via `generateUniqueSpriteName`).
 * The code-level parity test caught this — see tests/parity/code-level-parity.ts.
 *
 * @param userId         - the user ID to look up
 * @param knownSandboxId - if provided, this is the actual Fly app name; used as-is
 */
export async function findUserSandbox(userId: string, knownSandboxId?: string): Promise<SandboxInfo | null> {
  const appName = knownSandboxId || appNameFromUserId(userId)
  try {
    // Ensure the app exists before checking machines
    await api<FlyApp>('GET', `/v1/apps/${appName}`)
    // A failed list throws: null reads as 'stopped' below, so one Fly API blip
    // showed a running machine as asleep.
    const machine = await getFirstMachine(appName, true)
    return {
      id: appName,
      status: machine ? mapMachineState(machine.state) : 'stopped',
      previewUrl: `https://${appName}.fly.dev`,
      userId,
      createdAt: machine?.created_at || new Date().toISOString(),
    }
  } catch (err) {
    const msg = (err as Error).message
    if (msg.includes('404') || msg.includes('Could not find')) return null
    // Non-404 errors (auth failure, network error, etc.) — rethrow so callers
    // can distinguish "app doesn't exist" from "lookup failed". Callers that
    // previously relied on null-for-any-error should catch this and skip
    // destructive cleanup (e.g. clearing the DB sandbox_id).
    console.error(`[machines] findUserSandbox failed: ${msg}`)
    throw err
  }
}

/**
 * Start (resume) a suspended or stopped sandbox.
 *
 * If machine is suspended: resume via /start (CRIU restore, ~300ms)
 * If machine is stopped: start via /start (cold boot from Docker image, ~1s)
 * Both paths: poll /health up to 60s
 */
export async function startSandbox(sandboxId: string, userId: string): Promise<SandboxInfo | null> {
  const appName = sandboxId // sandboxId IS the app name
  try {
    const machine = await getFirstMachine(appName)
    if (!machine) {
      console.warn(`[machines] No machine found for ${appName}`)
      return null
    }

    const previewUrl = `https://${appName}.fly.dev`
    console.log(`[machines] Starting machine ${machine.id} (state: ${machine.state})...`)

    // Start/resume the machine
    await api('POST', `/v1/apps/${appName}/machines/${machine.id}/start`)
    await waitForMachineState(appName, machine.id, 'started', 60)

    // Poll health
    const healthy = await waitForHealth(previewUrl, 30) // 30 × 2s = 60s
    return {
      id: appName,
      status: healthy ? 'running' : 'error',
      previewUrl,
      userId,
      createdAt: machine.created_at,
      ...(healthy ? {} : { error: 'Agent did not pass health check after start' }),
    }
  } catch (err) {
    console.error(`[machines] startSandbox failed: ${(err as Error).message}`)
    return null
  }
}

/**
 * Stop a sandbox machine (cold stop, waits for stopped state).
 * Delegates to stopMachineCold — no CRIU snapshot on Fly Machines in this path.
 */
export async function stopSandbox(sandboxId: string): Promise<boolean> {
  return stopMachineCold(sandboxId)
}

/**
 * Hard-stop a sandbox machine (cold stop, no CRIU snapshot).
 * Use this when autostop is 'off' and you want a clean stop/start cycle
 * without any checkpoint state — the machine will cold-boot on next start.
 */
export async function stopMachineCold(sandboxId: string): Promise<boolean> {
  const appName = sandboxId
  try {
    const machine = await getFirstMachine(appName)
    if (!machine) return true // nothing to stop
    await api('POST', `/v1/apps/${appName}/machines/${machine.id}/stop`)
    await waitForMachineState(appName, machine.id, 'stopped', 60)
    console.log(`[machines] Machine ${machine.id} stopped (cold)`)
    return true
  } catch (err) {
    console.error(`[machines] stopMachineCold failed: ${(err as Error).message}`)
    return false
  }
}

/**
 * Auto-grow (#429): when the machine's own /health says its volume is 85%+ full, extend it by 10 GB
 * up to 100 GB. The fullness is read here from the machine's /health, not from the caller; the machine
 * runs the user's code, so it can ask for a grow: the real bounds are the 100 GB ceiling, the pending-resize
 * check and the 60 s per-sandbox cooldown (in memory, reset on a frontend restart), at most +10 GB a minute.
 * Triggered by a dashboard visit (the only sender of `grow_disk`).
 */
const growLastAt = new Map<string, number>()
const GROW_COOLDOWN_MS = 60_000

export async function growVolume(sandboxId: string): Promise<{ grew: boolean; fromGb?: number; toGb?: number; needsRestart?: boolean; reason?: string }> {
  const appName = sandboxId
  // Paid action: at most one attempt a minute per sandbox, whatever the caller does.
  const now = Date.now()
  if (now - (growLastAt.get(sandboxId) ?? 0) < GROW_COOLDOWN_MS) return { grew: false, reason: 'cooldown' }
  growLastAt.set(sandboxId, now)
  const { disk } = await readOsbornHealth(sandboxId)
  if (!disk) return { grew: false, reason: 'no_disk_reading' }
  try {
    const vols = await api<{ id: string; size_gb: number; state?: string }[]>('GET', `/v1/apps/${appName}/volumes`)
    // The volume mounted at /workspace, else the first one Fly is not destroying.
    const mounted = ((await getFirstMachine(appName))?.config?.mounts as { volume?: string; path?: string }[] | undefined)?.find(x => x.path === '/workspace')?.volume
    const live = (vols ?? []).filter(v => !/destroy|deleted/i.test(v.state ?? ''))
    const vol = live.find(v => v.id === mounted) ?? live[0]
    if (!vol) return { grew: false, reason: 'no_volume' }
    const plan = planVolumeGrow(vol.size_gb, disk.pct, disk.totalGb)
    if (!plan.grow) {
      // The last grow has not reached the filesystem: tell the dashboard again on later visits.
      if (plan.reason === 'pending_resize') return { grew: false, reason: plan.reason, toGb: vol.size_gb }
      return { grew: false, reason: plan.reason }
    }
    const ext = await api<{ needs_restart?: boolean } | null>('PUT', `/v1/apps/${appName}/volumes/${vol.id}/extend`, { size_gb: plan.toGb })
    const needsRestart = ext?.needs_restart === true
    // Cost event: one line per extension so the owner can see every grow.
    console.warn(`[machines] volume grown ${plan.fromGb} -> ${plan.toGb} GB on ${appName} (${disk.pct}% full${needsRestart ? ', restart needed' : ''})`)
    return { grew: true, fromGb: plan.fromGb, toGb: plan.toGb, needsRestart }
  } catch (err) {
    console.warn(`[machines] growVolume failed on ${appName}: ${(err as Error).message}`)
    return { grew: false, reason: 'fly_error' }
  }
}

/**
 * Permanently delete a sandbox: destroy the machine, delete volumes, delete app.
 */
export async function deleteSandbox(sandboxId: string): Promise<boolean> {
  const appName = sandboxId
  try {
    // Destroy the machine first
    const machine = await getFirstMachine(appName)
    if (machine) {
      await api('DELETE', `/v1/apps/${appName}/machines/${machine.id}?force=true`)
      console.log(`[machines] Machine ${machine.id} destroyed`)
    }

    // Delete volumes
    try {
      const vols = await api<{ id: string }[]>('GET', `/v1/apps/${appName}/volumes`)
      for (const vol of vols || []) {
        await api('DELETE', `/v1/apps/${appName}/volumes/${vol.id}`)
      }
    } catch { /* ignore */ }

    // Delete app
    await api('DELETE', `/v1/apps/${appName}?force=true`)
    console.log(`[machines] App ${appName} deleted`)
    return true
  } catch (err) {
    console.error(`[machines] deleteSandbox failed: ${(err as Error).message}`)
    return false
  }
}

// ─────────────────────────────────────────
// Parity exports (drop-in replacement for sprites.ts)
// ─────────────────────────────────────────

/**
 * Alias to isMachinesConfigured — drop-in parity with sprites.ts isSpritesConfigured().
 */
export function isSpritesConfigured(): boolean {
  return isMachinesConfigured()
}

/**
 * Single health probe with 5s timeout, no retry loop.
 * Drop-in parity with sprites.ts checkOsbornHealth().
 *
 * Inspects the `livekit.status` field in the response body, not just HTTP 200.
 * Pre-fix (before 2026-06-01) this only checked `res.ok` — which meant a "ghost"
 * agent (process alive, LiveKit room dropped, never rejoined) was reported as
 * healthy. /api/sandbox `room-code` would then skip `restartService` and return
 * the stale room code; the frontend would mint a token for an empty room and
 * the user would be stuck in "Connecting..." forever. Now we require
 * `livekit.status === 'connected'` to consider the agent healthy. Statuses like
 * 'connecting', 'retrying', 'failed' all return false → caller invokes
 * restartService → fresh process → fresh LiveKit connection.
 *
 * @param previewUrl - full base URL (e.g. https://osborn-abc.fly.dev)
 */
export async function checkOsbornHealth(previewUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${previewUrl}/health`, {
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return false
    // Parse body to inspect livekit.status — the agent lies HTTP-200 when its
    // LiveKit room dropped. We need to look at the structured field to detect
    // ghost state. Defensive: if body parse fails or shape is unexpected, fall
    // back to the original res.ok behavior so we don't regress against older
    // image versions that don't return JSON (legacy / pre-0.8.x).
    try {
      const body = await res.json() as { status?: string; livekit?: { status?: string } }
      // 'idle' is the normal pre-connect state — agent is ready to receive /connect-room.
      // Only 'failed' (LiveKit hard error) warrants a restart. Treating 'idle' as
      // unhealthy was triggering restartService + 30s polling on every cold connect,
      // adding 10-13s of unnecessary latency before the first room.connect() call.
      if (body?.status === 'ok' && body?.livekit?.status === 'failed') {
        return false
      }
    } catch {
      // Non-JSON or unparseable — fall through and trust HTTP 200
    }
    return true
  } catch {
    return false
  }
}

/**
 * Repoint a (preferably stopped) machine's user-specific env at a new user and
 * restart it. Pool machines are provisioned with a placeholder owner, so the
 * three user-derived env keys (LIVEKIT_ROOM, DEV_APP_NAME, OSBORN_SYNC_TOKEN)
 * must be re-baked before a real user can use the machine. Everything else in
 * the env (forwardHostEnv platform keys) is owner-independent and already set.
 *
 * A config POST triggers an in-place Fly replacement; since we patched while
 * stopped, it settles in "stopped" — we then start + health-wait and return
 * the SandboxInfo callers expect. Returns null on any failure (caller falls
 * back to legacy createSandbox).
 */
export async function repointAndStartSandbox(
  appName: string,
  userId: string,
  syncToken?: string,
): Promise<SandboxInfo | null> {
  try {
    const machine = await getFirstMachine(appName)
    if (!machine) return null

    // Stop cold so the PATCH lands cleanly (mirrors updateOsbornImpl's flow).
    await stopMachineCold(appName)

    const existingConfig = (machine.config ?? {}) as Record<string, unknown>
    const cleanedEnv = {
      ...((existingConfig.env as Record<string, string>) ?? {}),
      ...getPlatformEnvVars(userId, syncToken),
    }
    delete cleanedEnv.HOME
    delete cleanedEnv.OSBORN_CWD
    // Strip host-only secrets (SUPABASE_SERVICE_ROLE_KEY, FLY_API_TOKEN, ...)
    // that older provisioning baked into the existing env — see MACHINE_ENV_DENYLIST.
    stripDeniedMachineEnv(cleanedEnv)
    // A spare keeps the image it was created with, so a pool filled before a
    // release hands new users the OLD agent. Re-point it at the current image
    // on claim — this POST already replaces the config and restarts the machine.
    // Stateless: configured image verbatim (same reason as createSandboxRaw —
    // the newest-semver swap would hand the spare the volume-based image).
    const image = isStatelessSandbox() ? getSandboxImage() : await resolveNewestSandboxImage()
    await api('POST', `/v1/apps/${appName}/machines/${machine.id}`, {
      config: { ...existingConfig, image, env: cleanedEnv },
    })

    const info = await startAfterReplace(appName, machine, userId, 'repoint')
    return info === 'unsettled' ? null : info
  } catch (err) {
    console.error(`[machines] repointAndStartSandbox(${appName}) failed: ${(err as Error).message}`)
    return null
  }
}

/**
 * Assign a sandbox to a user: prefer claiming a warm machine from the pool
 (see machine-pool.ts); fall back to legacy createSandbox on any pool failure.
 * Options are forwarded to whichever path runs, keeping the public signature
 * backward-compatible (options argument is new + optional).
 */
export async function assignFromPoolOrCreate(
  userId: string,
  options?: { autostopMode?: 'off' | 'stop'; sourceSnapshotId?: string; syncToken?: string },
): Promise<SandboxInfo> {
  if (process.env.CLOUD_PROVIDER !== 'machines') {
    return createSandbox(userId, options as never)
  }
  // Lazy import to avoid a module-load cycle: machine-pool imports helpers
  // from this module, so it must not be in this module's static import graph.
  const { takeSpareFromPool, replenishPool } = await import('./machine-pool')
  const claimed = await takeSpareFromPool(userId, {
    sourceSnapshotId: options?.sourceSnapshotId,
    syncToken: options?.syncToken,
  }).catch((err) => {
    console.warn(`[machines] pool claim failed for ${userId}, falling back to createSandbox: ${(err as Error).message}`)
    return null
  })
  if (claimed) {
    void replenishPool()
    return claimed
  }
  const info = await createSandbox(userId, options)
  void replenishPool()
  return info
}

/**
 * Restart the osborn process in a sandbox — stops the machine cold then starts it.
 * Returns true if the machine comes back healthy.
 * Drop-in parity with sprites.ts restartService().
 *
 * @param sandboxId - the app name (e.g. "osborn-abc123def456")
 * @param userId    - user ID, required for startSandbox
 */
export async function restartService(sandboxId: string, userId?: string): Promise<boolean> {
  const stopped = await stopMachineCold(sandboxId)
  if (!stopped) {
    console.warn(`[machines] restartService: stopMachineCold failed for ${sandboxId}`)
  }
  const info = await startSandbox(sandboxId, userId ?? '')
  return info?.status === 'running'
}

/**
 * Fetch the latest published version of `osborn` from the npm registry.
 * Returns a concrete version string like "0.8.31". Throws on network failure.
 */
export async function resolveOsbornLatest(): Promise<string> {
  const res = await fetch(`${NPM_REGISTRY}/osborn/latest`, {
    signal: AbortSignal.timeout(5000),
  })
  if (!res.ok) {
    throw new Error(`npm registry returned ${res.status} for osborn/latest`)
  }
  const data = (await res.json()) as { version?: string }
  if (!data.version) throw new Error('npm registry response missing version field')
  return data.version
}

/**
 * Read the version of osborn currently running on a Fly Machines sandbox.
 *
 * Strategy:
 *  1. GET /health — if the response body has a `version` field, return it.
 *  2. Fall back to machine.image_ref.tag from the Fly API.
 *  3. Return null if both fail.
 *
 * @param sandboxId - the app name (e.g. "osborn-abc123def456")
 */
export async function readInstalledOsbornVersion(sandboxId: string): Promise<string | null> {
  return (await readOsbornHealth(sandboxId)).version
}

/**
 * The running agent's /health: its version (null when unreachable, see below),
 * the entrypoint's last volume sync outcome and its volume fullness (null on older agents).
 */
export async function readOsbornHealth(sandboxId: string): Promise<{ version: string | null; volumeSync: VolumeSyncStatus | null; disk: { pct: number; totalGb: number } | null }> {
  const appName = sandboxId
  const previewUrl = `https://${appName}.fly.dev`

  // ONLY trust the running container's /health endpoint. We previously fell back
  // to the Fly Machines API's image_ref.tag, but that's the *configured* image
  // tag — Fly reports the new tag immediately after our PATCH, before the
  // container has pulled, unpacked, or run that image. During the in-place
  // replacement window the tag says "0.9.36" while the running container is
  // still "0.9.35", causing updateOsbornImpl to declare success on a failed
  // update. Returning null instead lets the caller treat the version as
  // unknown and surface a real failure.
  try {
    const res = await fetch(`${previewUrl}/health`, {
      signal: AbortSignal.timeout(5000),
    })
    if (res.ok) {
      const data = (await res.json()) as { version?: string; volumeSync?: VolumeSyncStatus | null; disk?: { pct?: number; totalGb?: number } }
      const disk = typeof data.disk?.pct === 'number' && typeof data.disk?.totalGb === 'number' ? { pct: data.disk.pct, totalGb: data.disk.totalGb } : null
      return { version: data.version || null, volumeSync: data.volumeSync ?? null, disk }
    }
  } catch {
    // /health unreachable → unknown
  }

  return { version: null, volumeSync: null, disk: null }
}

// Per-sandbox in-flight lock for updateOsborn.
// Concurrent calls collide destructively (stop → PATCH → start in sequence).
// The lock returns the in-flight promise to subsequent callers so they get the
// same result instead of triggering parallel work.
const updateInflight = new Map<string, Promise<{ success: boolean; version: string | null; log: string }>>()

// ─── Update result store (signal #4: server-side last-known outcome) ─────────
//
// `verify-update` needs a server-side source of truth for whether the most
// recent `updateOsborn` finished — independent of whether the long-held POST
// response reached the browser. Without this, a Safari fetch drop during the
// ~90s update window leaves the dashboard guessing. With this, the dashboard
// can call `verify-update` and learn the actual outcome.
//
// In-memory Map is fine on Railway (single Node process, single replica per
// service). If we ever scale frontend > 1 replica or restart frontend mid-
// update, the next verify call returns `null` for `lastUpdateResult`. That's
// not a regression vs today — the dashboard already has to fall back to
// version probing in that case. We just buy a higher-fidelity signal when
// available.
export interface UpdateResult {
  sandboxId: string
  status: 'in-progress' | 'success' | 'error'
  targetVersion: string | null
  installedVersion: string | null
  error: string | null
  startedAt: number          // epoch ms
  completedAt: number | null // epoch ms; null while in-progress
  log: string
}

const lastUpdateResult = new Map<string, UpdateResult>()

export function getLastUpdateResult(sandboxId: string): UpdateResult | null {
  return lastUpdateResult.get(sandboxId) ?? null
}

function setUpdateResult(r: UpdateResult): void {
  lastUpdateResult.set(r.sandboxId, r)
}

/**
 * Upgrade osborn on a Fly Machines sandbox to a target version.
 *
 * Flow:
 *  1. Serialize concurrent calls (per-sandbox in-flight dedup lock)
 *  2. Resolve target version (npm registry latest, unless caller passed one)
 *  3. stopMachineCold — clean stop before config change
 *  4. PATCH machine config with updated image via Fly Machines API
 *  5. startSandbox — cold boot from new image
 *  6. readInstalledOsbornVersion — confirm installed version
 *  7. Return { success, version, log }
 *
 * @param sandboxId - the app name (e.g. "osborn-abc123def456")
 * @param userId    - user ID for startSandbox
 * @param version   - optional target version. Omit to use npm registry latest.
 */
export async function updateOsborn(
  sandboxId: string,
  userId: string,
  version?: string,
  syncToken?: string,
): Promise<{ success: boolean; version: string | null; log: string }> {
  const existing = updateInflight.get(sandboxId)
  if (existing) {
    console.log(`[machines] updateOsborn: join in-flight call for ${sandboxId} (de-duped)`)
    return existing
  }

  const work = updateOsbornImpl(sandboxId, userId, version, syncToken)
  updateInflight.set(sandboxId, work)
  work.finally(() => {
    if (updateInflight.get(sandboxId) === work) {
      updateInflight.delete(sandboxId)
    }
  })
  return work
}

/**
 * Real exec inside a running Fly Machine via POST /v1/apps/{app}/machines/{id}/exec.
 *
 * Distinct from execInSprite() below: that one is the backend-specific logs
 * adapter retained for the /api/sandbox 'fetch-log' route, which historically
 * predates this endpoint being wired up. New code should call this directly.
 */
async function execInMachine(
  appName: string,
  machineId: string,
  cmd: string[],
  timeoutSec = 60,
): Promise<{ exitCode: number; stdOut: string; stdErr: string }> {
  try {
    // IMPORTANT: Fly's exec endpoint has TWO accepted body shapes:
    //   - { cmd: "shell string here", ... }       — `cmd` is a string (shell-interpreted)
    //   - { command: ["bin", "arg1", ...], ... }  — `command` is an array (no shell)
    // Sending `cmd: [array]` returns 400 "cannot unmarshal array into ... cmd of type string"
    // (the original v0.9.38 implementation hit this and every update fell back to image-swap
    // because isManifestAware silently returned false on the 400). We use `command` (array)
    // here because it's safer: no shell escaping needed for arbitrary args.
    const res = await fetch(
      `${FLY_API_BASE}/v1/apps/${appName}/machines/${machineId}/exec`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${getApiToken()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ command: cmd, timeout: timeoutSec }),
        signal: AbortSignal.timeout((timeoutSec + 10) * 1000),
      },
    )
    if (!res.ok) {
      const text = await res.text()
      return { exitCode: 1, stdOut: '', stdErr: `exec API ${res.status}: ${text.substring(0, 300)}` }
    }
    // Fly's response uses snake_case: { stdout, stderr, exit_code, exit_signal }
    const data = await res.json() as {
      exit_code?: number; exitCode?: number
      stdout?: string; stdOut?: string
      stderr?: string; stdErr?: string
    }
    return {
      exitCode: data.exit_code ?? data.exitCode ?? 1,
      stdOut: data.stdout ?? data.stdOut ?? '',
      stdErr: data.stderr ?? data.stdErr ?? '',
    }
  } catch (err) {
    return { exitCode: 1, stdOut: '', stdErr: `execInMachine error: ${(err as Error).message}` }
  }
}

/**
 * Probe whether this machine's image has the /etc/osborn-manifest-aware
 * marker. Currently unused by any active update flow (see comment near
 * updateViaManifest below for why the manifest path was abandoned), but kept
 * as a diagnostic helper for ad-hoc operator queries / future tooling.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function isManifestAware(appName: string, machineId: string): Promise<boolean> {
  const res = await execInMachine(appName, machineId, ['test', '-f', '/etc/osborn-manifest-aware'], 10)
  return res.exitCode === 0
}

async function updateOsbornImpl(
  sandboxId: string,
  userId: string,
  version?: string,
  syncToken?: string,
): Promise<{ success: boolean; version: string | null; log: string }> {
  const startedAt = Date.now()
  // Seed the result store immediately so verify-update knows an update is
  // in-flight even if the caller never gets the final response (mobile
  // Safari closing the socket etc.). Subsequent updates overwrite this
  // entry — we only care about the LAST update per sandbox.
  setUpdateResult({
    sandboxId,
    status: 'in-progress',
    targetVersion: version ?? null,
    installedVersion: null,
    error: null,
    startedAt,
    completedAt: null,
    log: 'updateOsborn: started',
  })

  // Helper to record a terminal outcome before returning. Mirrors what we
  // return to the caller so the dashboard sees the same shape it always
  // did, just persisted server-side too.
  const finish = (
    payload: { success: boolean; version: string | null; log: string },
    targetForLog: string | null,
  ): { success: boolean; version: string | null; log: string } => {
    setUpdateResult({
      sandboxId,
      status: payload.success ? 'success' : 'error',
      targetVersion: targetForLog,
      installedVersion: payload.version,
      error: payload.success ? null : payload.log,
      startedAt,
      completedAt: Date.now(),
      log: payload.log,
    })
    return payload
  }

  // Stateless machines run the image's osborn, not a volume copy, so an update
  // is an image rebuild + FLY_SANDBOX_IMAGE bump by an operator. Say so instead
  // of PATCHing the same image (a pointless restart that drops the ephemeral
  // disk) and then failing the version check.
  if (isStatelessSandbox()) {
    return finish(
      { success: false, version: null, log: 'Stateless sandbox: update by rebuilding the image and bumping FLY_SANDBOX_IMAGE' },
      version ?? null,
    )
  }

  let targetVersion: string
  try {
    targetVersion = version ?? (await resolveOsbornLatest())
  } catch (err) {
    return finish(
      { success: false, version: null, log: `Could not resolve target version: ${(err as Error).message}` },
      null,
    )
  }

  console.log(`[machines] updateOsborn: target=${targetVersion} on ${sandboxId}`)
  // Update the in-progress entry with the resolved target version so
  // verify-update can render "Installing v0.9.24…" even before the patch
  // lands.
  setUpdateResult({
    sandboxId,
    status: 'in-progress',
    targetVersion,
    installedVersion: null,
    error: null,
    startedAt,
    completedAt: null,
    log: `updateOsborn: target=${targetVersion}`,
  })

  const appName = sandboxId

  // Step 1: Get the current machine config
  const machine = await getFirstMachine(appName)
  if (!machine) {
    return finish({ success: false, version: null, log: `No machine found for app ${appName}` }, targetVersion)
  }

  // Step 2: IMAGE-SWAP UPDATE PATH (primary, only path as of 0.9.47).
  //
  // Sacrificial verification 2026-05-28 confirmed two things:
  //   1. The chroot architecture works (/opt/npm-global on volume, osborn
  //      boots inside chroot, /health 200).
  //   2. In-place `chroot npm install -g osborn@X` works but is SLOWER than
  //      image-swap (~3 min for 440-package npm install vs ~1-2 min for
  //      image-swap). Also OOM-prone on 2GB machines because the
  //      onnxruntime-node postinstall extracts 1.5GB+ of CUDA libs in
  //      memory while osborn is concurrently running. `--ignore-scripts`
  //      avoids the OOM but is fragile across dep version bumps.
  //
  // So we keep image-swap as the only active update path. The NEW
  // Dockerfile entrypoint (chroot architecture) detects OSBORN_IMAGE_VERSION
  // mismatch on boot and re-extracts /opt/npm-global from the new image's
  // baked seed tarball (~5s). End-to-end: image-swap (~1-2 min) + tarball
  // re-extract (~5s) = ~1-2 min total, same as legacy image-swap, but with
  // volume-as-truth architecture in place.
  //
  // Clear any stale manifest file from the abandoned manifest-flow (best-
  // effort, fire-and-forget).
  execInMachine(appName, machine.id, ['rm', '-f', '/workspace/.osborn-want-version'], 5).catch(() => {})

  // Step 3: Stop the machine cold before changing config
  console.log(`[machines] updateOsborn: stopping machine ${machine.id}`)
  const stopped = await stopMachineCold(sandboxId)
  if (!stopped) {
    console.warn(`[machines] updateOsborn: stopMachineCold did not confirm stopped state — proceeding anyway`)
  }

  // Step 3: PATCH machine config with new image
  // Fly Machines uses POST /machines/{id} to update config (same as create endpoint).
  //
  // VERSION-PINNED: pass `targetVersion` so the URL is `agent:0.9.24`, not
  // `agent:latest`. `fly deploy --image-label X.Y.Z` (in image-build-check.ts)
  // only writes the version tag — it does NOT move `:latest`. If we kept
  // pulling `:latest` here, the registry would return whatever stale digest
  // happens to be sitting there from a previous build, and the user's
  // "Update to vX.Y.Z" click would silently re-install the old version.
  // Pinning to the resolved target version makes upgrades deterministic.
  // Stateless: the configured image verbatim — retagging to `agent:<semver>`
  // would swap the machine onto the volume image (no mount, no state sync).
  const newImage = isStatelessSandbox() ? getSandboxImage() : getSandboxImage(targetVersion)
  // Strip HOME / OSBORN_CWD from the existing machine config env before the
  // PATCH. The Fly machine update replaces the full config, but we build it by
  // spreading the EXISTING config — which carries any stale env baked in at
  // original provisioning time (notably HOME=/root from pre-HOME-on-volume
  // machines). A stale HOME=/root would override the new image's HOME=/workspace
  // and send all writes (OAuth, sessions) to the ephemeral overlay → wiped on
  // every restart. By deleting HOME/OSBORN_CWD here, the image's Dockerfile ENV
  // defaults (HOME=/workspace, OSBORN_CWD=/workspace) take effect, so ~/.claude
  // resolves to /workspace/.claude (the volume, where data already lives). This
  // is what makes an existing-machine update actually migrate to the volume
  // instead of silently staying broken. (Found 2026-06-01: osbornojure ran the
  // new image but kept stale HOME=/root, persisting nothing.)
  const existingConfig = (machine.config ?? {}) as Record<string, unknown>
  // Re-forward the full platform env on every update. Previously this path only
  // spread the EXISTING machine env (then stripped HOME/OSBORN_CWD) — so a key
  // rotated or added on the frontend host NEVER reached an existing machine; the
  // only way a key changed was destroy+recreate. Merging fresh getPlatformEnvVars
  // OVER the existing env makes an image-swap update actually propagate the current
  // key set (added/rotated keys land; keys dropped from the source are intentionally
  // left as-is rather than deleted, to avoid clobbering anything set out-of-band).
  const cleanedEnv = {
    ...((existingConfig.env as Record<string, string>) ?? {}),
    ...getPlatformEnvVars(userId, syncToken),
  }
  delete cleanedEnv.HOME
  delete cleanedEnv.OSBORN_CWD
  // Exception to "dropped keys are left as-is": host-only secrets must never
  // live on a user machine. Machines provisioned while SUPABASE_SERVICE_ROLE_KEY
  // was forwarded still carry it in their env; strip it (and the rest of
  // MACHINE_ENV_DENYLIST) on every update.
  const deniedRemoved = stripDeniedMachineEnv(cleanedEnv)
  if (deniedRemoved.length) {
    console.log(`[machines] updateOsborn: stripped host-only env keys from ${appName}: ${deniedRemoved.join(', ')}`)
  }
  console.log(`[machines] updateOsborn: patching machine config image=${newImage} (re-forwarded platform env; stripped stale HOME/OSBORN_CWD)`)
  try {
    await api('POST', `/v1/apps/${appName}/machines/${machine.id}`, {
      config: {
        ...existingConfig,
        env: cleanedEnv,
        image: newImage,
      },
    })
  } catch (err) {
    return finish(
      { success: false, version: null, log: `Machine config PATCH failed: ${(err as Error).message}` },
      targetVersion,
    )
  }

  // Step 4: Wait for the replacement to settle, then start.
  // A config PATCH with a new image triggers an in-place machine replacement on Fly.
  // The replacement lands in whatever state the machine was in BEFORE the PATCH —
  // we just stopped it in step 2, so it lands in "stopped". The earlier flow tried
  // /wait?state=started which Fly rejects with HTTP 400 in this case (the machine
  // isn't transitioning toward started), then fell through to startSandbox which
  // hit 412 ("machine getting replaced, refusing to start") because the replacement
  // was still in flight.
  //
  // Correct flow: poll GET /machines/{id} until state leaves "replacing" (lands in
  // "stopped"), then explicitly start. This is robust to Fly's state machine and
  // avoids depending on the /wait endpoint's quirks across transition boundaries.
  // 300s (was 120s). Measured on a production-scale volume (974 JSONL / 690MB,
  // 2026-06-09): a normal replace settles in ~39s warm / ~64s cold — the only
  // big, variable cost is the image pull (24–55s). The volume open (~2–6s) and
  // session inventory (<1s over 974 files) are negligible. But the old 120s
  // ceiling had almost no margin: a cold pull + a transient Fly-infra latency
  // spike (a 38s prepare→volume gap + the EBUSY-unclean-unmount aftermath)
  // stacked past 120s once and left the machine wedged in `replacing`, offline
  // (the "stuck on 5.1" incident — required manual rollback to recover). 300s
  // gives ~5x headroom over the typical replace so a transient spike is absorbed
  // instead of bricking the update.
  console.log(`[machines] updateOsborn: waiting for replacement to settle`)
  const info = await startAfterReplace(appName, machine, userId, 'update')
  if (info === 'unsettled') {
    return finish(
      { success: false, version: null, log: 'Machine replacement did not settle within 300s' },
      targetVersion,
    )
  }

  if (!(await cameUpAfterReplace(appName, info))) {
    // Say what Fly reports, so a real failure names its cause (#525).
    const m = await getFirstMachine(appName)
    const last = [...(m?.events ?? [])].sort((a, b) => b.timestamp - a.timestamp)[0]
    const event = last ? `${last.type}${last.status ? `/${last.status}` : ''}` : 'none'
    return finish(
      { success: false, version: null, log: `Machine did not come back healthy after image update (state ${m?.state ?? 'unknown'}, last event ${event})` },
      targetVersion,
    )
  }

  // Step 5: Read the installed version. NOTE: this is signal #2 — even if
  // we got here, the install only counts as a real success if /health
  // reports the target version. If the probe fails or reports an older
  // version, surface that as an error instead of claiming success.
  let { version: installed, volumeSync } = await readOsbornHealth(sandboxId)
  // One dropped request must not fail a healthy update.
  for (let i = 0; !installed && i < 5; i++) {
    await new Promise((r) => setTimeout(r, 2000))
    ;({ version: installed, volumeSync } = await readOsbornHealth(sandboxId))
  }
  if (!installed) {
    return finish(
      { success: false, version: null, log: 'Machine running but /health did not return a version' },
      targetVersion,
    )
  }
  if (installed !== targetVersion) {
    // The entrypoint could not put the new version on the volume (disk full, npm failed).
    const syncProblem = volumeSyncProblem(volumeSync, targetVersion)
    return finish(
      {
        success: false,
        version: installed,
        // Shown after "Update failed: ".
        log: syncProblem ?? `Machine running on v${installed} but expected v${targetVersion} — image swap did not take effect`,
      },
      targetVersion,
    )
  }
  console.log(`[machines] updateOsborn: success — osborn installed=${installed} on ${sandboxId}`)
  return finish(
    {
      success: true,
      version: installed,
      log: `Updated to image ${newImage} (osborn@${installed})`,
    },
    targetVersion,
  )
}

const IMAGE_OSBORN_PKG = '/usr/local/lib/node_modules/osborn/package.json'
const VOLUME_PREFIX = '/workspace/.npm-global'
const VOLUME_MODULES = `${VOLUME_PREFIX}/lib/node_modules`
const STAGE_PREFIX = '/workspace/.osborn-stage'
// base64 text per exec argument, under Linux's 128 KB single-argument limit.
const TARBALL_CHUNK_CHARS = 96 * 1024
/** Fly exec timeout for the staged npm install (the install keeps running past it). */
export const DEV_INSTALL_TIMEOUT_SEC = 600

/** The osborn version baked into the machine's image (what the entrypoint compares against). */
export async function readImageOsbornVersion(appName: string): Promise<string | null> {
  const machine = await getFirstMachine(appName)
  if (!machine) return null
  const r = await execInMachine(appName, machine.id, ['node', '-p', `require('${IMAGE_OSBORN_PKG}').version`], 15)
  return r.exitCode === 0 && r.stdOut.trim() ? r.stdOut.trim() : null
}

/**
 * Stop, replace the machine's config, start it and wait for /health (longer
 * than a plain start when the machine came up: a boot that reinstalls osborn
 * from npm takes minutes). `applied` is false only when the config never
 * reached Fly.
 */
async function bootWithConfig(
  appName: string,
  machine: FlyMachine,
  config: Record<string, unknown>,
  userId: string,
  label: string,
): Promise<{ applied: boolean; healthy: boolean; error?: string }> {
  try {
    await stopMachineCold(appName)
    await api('POST', `/v1/apps/${appName}/machines/${machine.id}`, { config })
  } catch (err) {
    return { applied: false, healthy: false, error: (err as Error).message }
  }
  try {
    const info = await startAfterReplace(appName, machine, userId, label)
    if (info === 'unsettled') return { applied: true, healthy: false }
    return { applied: true, healthy: await cameUpAfterReplace(appName, info) }
  } catch (err) {
    return { applied: true, healthy: false, error: (err as Error).message }
  }
}

/** Machine-config metadata key holding the original init.exec while a rollback override is applied. */
const ROLLBACK_ORIG_EXEC_KEY = 'osborn_rollback_orig_exec'
/** Present in package.json only on a dev build (fly-dev-install.ts sets it). */
const DEV_SHA_MARK = '"osbornDevSha"'
/** Swap-script stdout markers: it started, and it is about to change the volume. */
const SWAP_BEGIN = 'osborn-swap-begin'
const SWAP_MOVING = 'osborn-swap-moving'
/** Written (in /tmp, so for that boot only) by a rollback override that reinstalls from npm. */
const ROLLBACK_NPM_MARK = '/tmp/osborn-rollback-npm'

/**
 * The rollback init override's script (runs before the machine's own init).
 * A released .osborn-prev is moved back. Otherwise the live osborn becomes a
 * placeholder whose version matches no image, the image's version is
 * installed from npm into a staging prefix and renamed in. Interrupted at any
 * point, the volume holds the placeholder, nothing, or the full package, and
 * the entrypoint resyncs from npm on the next boot in the first two cases
 * (it resyncs whenever the volume version differs from the image's).
 */
function rollbackInitScript(): string {
  const M = VOLUME_MODULES
  const R = '/workspace/.osborn-rollback-stage'
  return [
    `M=${M}; R=${R}`,
    `if [ -f "$M/.osborn-prev/package.json" ] && ! grep -q '${DEV_SHA_MARK}' "$M/.osborn-prev/package.json"; then`,
    '  rm -rf "$M/osborn" && mv "$M/.osborn-prev" "$M/osborn"',
    'else',
    `  touch ${ROLLBACK_NPM_MARK}`,
    `  rm -rf "$M/osborn" && mkdir -p "$M/osborn" && printf '{"name":"osborn","version":"0.0.0-rollback"}\\n' > "$M/osborn/package.json"`,
    `  V=$(node -p "require('${IMAGE_OSBORN_PKG}').version") && rm -rf "$R" && npm install -g --prefix "$R" "osborn@$V" --no-audit --no-fund && rm -rf "$M/osborn" && mv "$R/lib/node_modules/osborn" "$M/osborn"`,
    '  rm -rf "$R"',
    'fi',
    'exec "$@"',
  ].join('\n')
}

/**
 * Put the last RELEASED build back on a machine, without exec: boot once with
 * the rollbackInitScript override, then restore the original config. The
 * original init.exec rides in the override's metadata, so an interrupted run
 * leaves it on the machine. Never restores a dev build.
 */
async function rollbackDevBuild(appName: string, userId: string): Promise<string> {
  const machine = await getFirstMachine(appName)
  if (!machine?.config) return 'Rollback failed: could not read the machine config; the machine may be stopped with the dev build on it'
  const current = machine.config as Record<string, unknown>
  const { [ROLLBACK_ORIG_EXEC_KEY]: heldExec, ...metadata } = (current.metadata ?? {}) as Record<string, string>
  const init = (current.init ?? {}) as Record<string, unknown>
  let origExec = (init.exec as string[] | undefined) ?? ['/entrypoint.sh']
  if (heldExec) {
    try {
      origExec = JSON.parse(heldExec)
    } catch {
      return `Rollback failed: the machine config carries an unreadable metadata.${ROLLBACK_ORIG_EXEC_KEY}; fix init.exec by hand`
    }
  }
  const original = { ...current, init: { ...init, exec: origExec }, ...(current.metadata ? { metadata } : {}) }
  const M = VOLUME_MODULES
  const override = {
    ...original,
    init: { ...init, exec: ['sh', '-c', rollbackInitScript(), 'sh', ...origExec] },
    metadata: { ...metadata, [ROLLBACK_ORIG_EXEC_KEY]: JSON.stringify(origExec) },
  }
  const byHand = `restore init.exec to ${JSON.stringify(origExec)} and remove metadata.${ROLLBACK_ORIG_EXEC_KEY} by hand`
  console.warn(`[machines] rollbackDevBuild: booting ${appName} with a rollback init override; the original init.exec ${JSON.stringify(origExec)} is kept in metadata.${ROLLBACK_ORIG_EXEC_KEY}`)
  const first = await bootWithConfig(appName, machine, override, userId, 'rollback override')
  if (!first.applied) return `Rollback failed: the override config was not applied (${first.error}); nothing was changed and the dev build is still on the machine`
  if (first.error) console.warn(`[machines] rollbackDevBuild: override boot failed: ${first.error}`)
  if (!first.healthy && (await execInMachine(appName, machine.id, ['test', '-e', ROLLBACK_NPM_MARK], 15)).exitCode === 0) {
    // Reinstalling from npm: let it finish rather than stop it mid-install.
    console.warn(`[machines] rollbackDevBuild: ${appName} is reinstalling osborn from npm; waiting up to ${DEV_INSTALL_TIMEOUT_SEC}s for /health`)
    const until = Date.now() + DEV_INSTALL_TIMEOUT_SEC * 1000
    while (!first.healthy && Date.now() < until) first.healthy = await waitForHealth(`https://${appName}.fly.dev`, 5)
  }
  const second = await bootWithConfig(appName, machine, original, userId, 'rollback restore')
  if (!second.applied) return `Rollback INCOMPLETE: the machine config still carries the rollback init override (${second.error}); ${byHand}`
  if (!second.healthy) return `Rollback failed: original config restored but the machine is not healthy (override boot ${first.healthy ? 'was' : 'was not'} healthy)`
  const r = await execInMachine(appName, machine.id, ['node', '-p', `require('${M}/osborn/package.json').osbornDevSha || ''`], 15)
  if (r.exitCode !== 0) return 'Rollback uncertain: machine is healthy but the installed package could not be read'
  if (r.stdOut.trim()) return `Rollback failed: machine is healthy but still runs dev build ${r.stdOut.trim()}`
  return 'Rolled back: the last released build is restored and the machine is healthy'
}

/**
 * Install a packed osborn tarball (frontend/scripts/fly-dev-install.ts) on a
 * running machine's volume, without npm publish or an image swap: send it in
 * base64 chunks over exec, verify its sha256, npm install it into a staging
 * prefix while the agent keeps running, swap it into /workspace/.npm-global
 * with the skills it ships, restart, and confirm the machine runs it
 * (/health version, package.json osbornDevSha, `osborn` on the volume).
 *
 * spec.version MUST be the image's version: the entrypoint reinstalls osborn
 * from npm at boot when the volume copy's version differs from the image's
 * (a missing volume copy included). Only a released copy is ever kept as
 * .osborn-prev, the rollback copy. Any failure once the swap has started
 * changing the volume rolls back to the last released build.
 * No lock: do not press Update on the dashboard while this runs.
 */
export async function installOsbornSpec(
  appName: string,
  spec: { tarball: Buffer; sha256: string; devSha: string; version: string },
  userId: string,
): Promise<{ success: boolean; version: string | null; log: string }> {
  const machine = await getFirstMachine(appName)
  if (!machine) return { success: false, version: null, log: `No machine found for app ${appName}` }
  const fail = (log: string, version: string | null = null) => ({ success: false, version, log })
  const versionGate = async () => {
    const image = await readImageOsbornVersion(appName)
    const running = await readInstalledOsbornVersion(appName)
    if (image === spec.version && running === spec.version) return null
    return `Refusing: the build is v${spec.version} but the image carries v${image ?? 'unknown'} and /health reports v${running ?? 'unknown'}; update the machine first`
  }
  const refused = await versionGate()
  if (refused) return fail(refused)

  // Unique per run: a timed-out npm install keeps running and must not blend into a retry.
  const runId = `${spec.devSha.slice(0, 12)}-${Date.now().toString(36)}`
  const stage = `${STAGE_PREFIX}-${runId}`
  const staged = `${stage}/lib/node_modules/osborn`
  const tgz = `/tmp/osborn-dev-${runId}.tgz`
  const run = async (step: string, cmd: string[], timeoutSec: number) => {
    const r = await execInMachine(appName, machine.id, cmd, timeoutSec)
    if (r.exitCode !== 0) throw new Error(`${step} failed (exit ${r.exitCode}): ${(r.stdErr || r.stdOut).substring(0, 400)}`)
    return r.stdOut.trim()
  }
  const M = VOLUME_MODULES

  try {
    await run('reset', ['sh', '-c', `rm -rf ${STAGE_PREFIX}-* /tmp/osborn-dev-*.tgz*`], 30)
    const b64 = spec.tarball.toString('base64')
    for (let i = 0; i < b64.length; i += TARBALL_CHUNK_CHARS) {
      await run('upload', ['sh', '-c', `printf %s "$1" >> ${tgz}.b64`, 'sh', b64.slice(i, i + TARBALL_CHUNK_CHARS)], 30)
    }
    await run('decode', ['sh', '-c', `base64 -d ${tgz}.b64 > ${tgz} && rm -f ${tgz}.b64`], 30)
    const sum = (await run('sha256sum', ['sha256sum', tgz], 30)).split(/\s+/)[0]
    if (sum !== spec.sha256) throw new Error(`sha256 mismatch: got ${sum}, expected ${spec.sha256}`)
    console.log(`[machines] installOsbornSpec: staging npm install of v${spec.version} on ${appName}`)
    await run('npm install', ['npm', 'install', '-g', '--prefix', stage, tgz, '--no-audit', '--no-fund'], DEV_INSTALL_TIMEOUT_SEC)
    const stagedVersion = await run('staged version', ['node', '-p', `require('${staged}/package.json').version`], 15)
    if (stagedVersion !== spec.version) throw new Error(`staged package is v${stagedVersion}, expected v${spec.version}`)
    const late = await versionGate() // the image may have changed during the install
    if (late) throw new Error(late)
  } catch (err) {
    return fail((err as Error).message)
  }

  // Swap right before the restart; every move is a rename on the volume. A
  // released live copy becomes .osborn-prev (the rollback copy); a dev one goes
  // to .osborn-old and is discarded, so a released backup is never replaced by
  // a dev build. Both names fall under the entrypoint's `.osborn-*` cleanup,
  // and a volume left with no osborn boots the image's version from npm. Each
  // skill is copied under a temp name and renamed in. A failure once the
  // volume may have changed is rolled back like a failed restart; one before
  // the first move (or with no sign the script ran past it) is not.
  const swap = await execInMachine(appName, machine.id, ['sh', '-c', [
    'set -e',
    `M=${M}`,
    `echo ${SWAP_BEGIN}`,
    `test -f ${staged}/package.json`,
    `echo ${SWAP_MOVING}`,
    'rm -rf "$M/.osborn-old"',
    'if [ -d "$M/osborn" ]; then',
    `  if grep -q '${DEV_SHA_MARK}' "$M/osborn/package.json" 2>/dev/null; then mv "$M/osborn" "$M/.osborn-old"`,
    '  else rm -rf "$M/.osborn-prev" && mv "$M/osborn" "$M/.osborn-prev"; fi',
    'fi',
    `mv ${staged} "$M/osborn"`,
    `mkdir -p ${VOLUME_PREFIX}/bin && cd ${VOLUME_PREFIX}/bin`,
    `node -e 'const b=require("../lib/node_modules/osborn/package.json").bin||{};for(const[k,v]of Object.entries(typeof b==="string"?{osborn:b}:b))console.log(k+" "+v)' | while read n p; do ln -sfn "../lib/node_modules/osborn/$p" "$n"; chmod +x "$n"; done`,
  ].join('\n')], 120)
  if (swap.exitCode !== 0) {
    const why = `swap failed (exit ${swap.exitCode}): ${(swap.stdErr || swap.stdOut).substring(0, 400)}`
    if (swap.stdOut.includes(SWAP_BEGIN) && !swap.stdOut.includes(SWAP_MOVING)) {
      return fail(`${why}; nothing on the volume was changed, the live build is untouched`)
    }
    console.warn(`[machines] installOsbornSpec: swap on ${appName} failed; rolling back without exec`)
    return fail(`${why}. ${await rollbackDevBuild(appName, userId)}`)
  }

  const installed = (await restartService(appName, userId)) ? await readInstalledOsbornVersion(appName) : null
  if (!installed) {
    console.warn(`[machines] installOsbornSpec: ${appName} not healthy after restart; rolling back without exec`)
    return fail(`Dev build did not come up healthy after restart. ${await rollbackDevBuild(appName, userId)}`)
  }
  const devSha = await run('verify', ['node', '-p', `require('${M}/osborn/package.json').osbornDevSha`], 15).catch(() => '')
  const bin = await run('verify', ['sh', '-c', 'readlink -f "$(command -v osborn)"'], 15).catch(() => '')
  if (installed !== spec.version || devSha !== spec.devSha || !bin.startsWith(`${VOLUME_PREFIX}/`)) {
    return fail(`Machine is not running the dev build after restart (version ${installed ?? 'unknown'}, osbornDevSha ${devSha || 'none'}, osborn at ${bin || 'unknown'}); it was replaced or not loaded`, installed)
  }
  // .osborn-prev stays: it is the rollback copy (the entrypoint clears it on the next version change).
  await run('cleanup', ['rm', '-rf', `${M}/.osborn-old`, stage, tgz], 60).catch(() => {})
  return { success: true, version: installed, log: `Installed dev build ${spec.devSha} as osborn@${installed}` }
}

// REMOVED 2026-05-22: updateViaManifest function.
//
// Was meant as a faster update mechanism that wrote a manifest file to the
// volume, then called restartService to let the entrypoint npm-install the
// new version at boot. In practice it broke updates in production:
//   - restartService restarts on the SAME image config (no PATCH), so the
//     entrypoint always sees a version mismatch when the desired version
//     differs from the image-baked one.
//   - The runtime `npm install -g osborn@<target>` hung on the Fly machine
//     (network blip + 363 deps to fetch), preventing the entrypoint from
//     ever reaching `exec osborn` → container boot-looped.
//   - Even on successful install, Fly wipes overlay on every stop/start, so
//     the install doesn't persist — every restart pays the same cost.
//
// Image-swap (PATCH config to new image tag) is the only path that works
// reliably without NPM_CONFIG_PREFIX=/workspace/.npm-global. The marker file
// (/etc/osborn-manifest-aware) + entrypoint manifest check are still in
// place as harmless infrastructure for potential future use, but no caller
// invokes them from this file anymore. See updateOsbornImpl above for the
// active flow.

/**
 * Fetch recent log output from a Fly Machines sandbox via the Fly logs API.
 *
 * No exec API exists on Fly Machines — this is the closest equivalent.
 * The command/args/env/timeout parameters are accepted for API parity with
 * sprites.ts execInSprite() but are ignored in the implementation.
 *
 * Returns exitCode 0 on success with log lines in `output`.
 *
 * @param sandboxId  - the app name (e.g. "osborn-abc123def456")
 * @param _cmd       - ignored (no exec API on Fly Machines)
 * @param _args      - ignored
 * @param _timeoutSec - ignored
 * @param _env       - ignored
 */
export async function execInSprite(
  sandboxId: string,
  _cmd: string,
  _args?: string[],
  _timeoutSec?: number,
  _env?: Record<string, string>,
): Promise<{ exitCode: number; output: string }> {
  const appName = sandboxId
  try {
    const machine = await getFirstMachine(appName)
    if (!machine) {
      return { exitCode: 1, output: `No machine found for app ${appName}` }
    }

    // Fly Machines does NOT expose a REST /logs endpoint (the previous
    // implementation hit /v1/apps/{app}/machines/{id}/logs which returns 404
    // → that 404 string was getting uploaded as "the session log" for every
    // disconnect since this code was written). Verified 2026-05-27 by curling
    // it directly.
    //
    // Correct approach: read the persistent log file written by the entrypoint
    // (tee'd to /workspace/osborn.log — see Dockerfile.sandbox). The exec API
    // works fine; we used it for stopMachineCold and waitForReplacementComplete.
    const result = await execInMachine(
      appName,
      machine.id,
      ['tail', '-n', '500', '/workspace/osborn.log'],
      15,
    )
    if (result.exitCode === 0) {
      return { exitCode: 0, output: result.stdOut || '(empty log)' }
    }
    // exit_code != 0 typically means the log file doesn't exist yet (sprite
    // hasn't booted with the tee'd entrypoint yet — applies until image
    // bake includes the new Dockerfile). Surface stderr for diagnostics.
    const errMsg = result.stdErr.trim() || `tail exited ${result.exitCode}`
    return {
      exitCode: result.exitCode,
      output: `[execInSprite] /workspace/osborn.log not readable: ${errMsg}\n` +
              `This sprite is likely on an older image that doesn't tee stdout to the log file. ` +
              `Update the sprite to pick up the latest osborn-sandbox image.`,
    }
  } catch (err) {
    return { exitCode: 1, output: `execInSprite error: ${(err as Error).message}` }
  }
}

/**
 * Check session layer consistency.
 *
 * Drop-in parity with sprites.ts checkSessionLayerConsistency() — returns the
 * SAME response shape (`SessionLayerConsistency` interface from sprites.ts) so
 * /api/sandbox can return the report verbatim and the dashboard can render the
 * same banner regardless of backend.
 *
 * No CRIU overlay filesystem exists on Fly Machines — the container view and
 * the mounted volume are always the same. `mismatch` is always false because
 * there's no layer to diverge from. Container count is the authoritative number.
 *
 * Fields we cannot populate without an exec API (which Fly Machines doesn't
 * expose for our use case) are filled with zero-as-equal-to-container so the
 * dashboard's "X persistent vs Y container" comparison renders as in-sync.
 */
export interface SessionLayerConsistency {
  persistentSessionCount: number
  persistentTotalJsonl: number
  persistentBytes: number
  containerSessionCount: number
  mismatch: boolean
  projects: Array<{ slug: string; jsonlCount: number; bigJsonlCount: number; totalBytes: number }>
}

export async function checkSessionLayerConsistency(
  _sandboxId: string,
  containerSessionCount: number,
): Promise<SessionLayerConsistency | null> {
  void _sandboxId
  return {
    persistentSessionCount: containerSessionCount,
    persistentTotalJsonl: containerSessionCount,
    persistentBytes: 0, // unknown without volume inspection — dashboard tolerates 0
    containerSessionCount,
    mismatch: false,
    projects: [],
  }
}

/**
 * Merge env vars into a machine's Fly config — the admin-only layer.
 *
 * THIS IS THE ADMIN TRUST BOUNDARY. The agent's /secrets endpoint authenticates
 * with the machine's own sync token, which the machine's USER holds, so anything
 * writable there is writable by that user. Platform routing (which provider and
 * model the agent runs on) is billed to keys shared across the fleet, so it must
 * not sit behind a per-user credential. Writing the Fly machine config requires
 * FLY_API_TOKEN, which an end user never has.
 *
 * Only a fully STOPPED machine is written. A config POST is an in-place Fly
 * replacement: patched while stopped it settles stopped, but replacing a running
 * machine kills a live voice session, replacing a suspended one discards its
 * suspend snapshot, and one mid-transition ('stopping', 'replacing') races that
 * transition. Routing is read at boot, so there is nothing to gain by racing any
 * of them — they are reported back and pick the change up when next written.
 *
 * That a config POST on a stopped machine settles back to "stopped" is the
 * behaviour repointAndStartSandbox already relies on and documents above — it
 * stops cold precisely so the patch lands that way. The difference here is that
 * this one does not start the machine afterwards, which is the point: routing is
 * read at boot, so the next ordinary start picks it up.
 *
 * The settle is verified rather than assumed: an unverified POST leaves the
 * machine in `replacing`, where a user waking it hits the 412 "machine getting
 * replaced, refusing to start" documented in updateOsbornImpl. A machine that
 * does not settle is reported `unsettled`, never `applied`. An empty-string
 * value deletes the key.
 */
export async function setMachineEnv(
  appName: string,
  patch: Record<string, string>,
): Promise<{ status: 'applied' | 'skipped-running' | 'no-machine' | 'unsettled' | 'failed'; reason?: string }> {
  try {
    const machine = await getFirstMachine(appName)
    if (!machine) return { status: 'no-machine' }
    // Allowlist, not a denylist: an unfamiliar future state must not be written.
    if (machine.state !== 'stopped') return { status: 'skipped-running', reason: `machine is ${machine.state}` }

    const existingConfig = (machine.config ?? {}) as Record<string, unknown>
    const env = { ...((existingConfig.env as Record<string, string>) ?? {}) }
    for (const [k, v] of Object.entries(patch)) {
      if (v === '') delete env[k]
      else env[k] = v
    }
    // Never let a host-only secret that older provisioning baked in survive a rewrite.
    stripDeniedMachineEnv(env)
    await api('POST', `/v1/apps/${appName}/machines/${machine.id}`, {
      config: { ...existingConfig, env },
    })
    // Same settle gate the image-roll path uses; without it a wedged machine
    // would still be reported as applied.
    // 300s, matching the image-roll path: its comment records a production wedge
    // where a shorter wait left a machine stuck in `replacing` and offline.
    const settled = await waitForReplacementComplete(appName, machine.id, 300)
    if (!settled) return { status: 'unsettled', reason: 'config replacement did not settle in 300s' }
    return { status: 'applied' }
  } catch (err) {
    return { status: 'failed', reason: (err as Error).message }
  }
}
