/**
 * Fly cross-org fleet migration steps (#862, part of #507). Server-only; the admin routes under
 * /api/admin/migrate/fleet call these. Reference: .claude/skills/org-migration/scripts/migrate.py.
 *
 * Every Fly call goes through an injected `FlyApi`, so a test fakes the whole API. The two org
 * tokens only travel in the request body and in Authorization headers: nothing here logs or
 * returns them.
 */
import { createHash } from 'node:crypto'
import { DST_SUFFIX, isPoolApp, resolveDstApp, type NameMap } from './org-migration'

export type FlyApi = (
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  token: string,
  body?: unknown,
) => Promise<{ status: number; data: any }>

export interface MigrationDeps {
  fly: FlyApi
  /** GET https://<app>.fly.dev/<path>: fly-proxy autostart wakes a stopped machine. */
  ping: (url: string) => Promise<void>
  sleep: (ms: number) => Promise<void>
  /** Bounded poll counts, so a test does not wait. */
  pollTries?: number
}

export interface MigrationTokens {
  src: string
  dst: string
}

export interface MigrationOpts {
  /** Dest sandbox app that holds the image (registry.fly.io/<app>:<ver>). */
  dstSandboxApp: string
  imageVer: string
  suffix: string
}

export const DEFAULT_OPTS: MigrationOpts = { dstSandboxApp: 'osborn-sandbox4', imageVer: 'latest', suffix: DST_SUFFIX }

/** Only osborn fleet apps: a mistyped or hostile name never reaches another app in either org. */
const APP_RE = /^osborn-[a-z0-9-]{1,56}$/
const EXCLUDE_APP = /(^fly-builder-|sandbox|voice-e2e|browser-spike)/
const STRIP_ENV = (k: string) => k === 'HOME' || k === 'OSBORN_CWD' || k.startsWith('DEV_')
/** Claude login + config: /sessions/export does not carry them. */
export const CREDENTIAL_FILES = [
  '/workspace/.claude/.credentials.json',
  '/workspace/.claude.json',
  '/workspace/.claude/.config.json',
]

export function isAppName(s: unknown): s is string {
  return typeof s === 'string' && APP_RE.test(s)
}

/** A sprite or pool app that enumerateFleet lists: never the image app, the builder or the test apps. */
export function isFleetApp(s: unknown): s is string {
  return isAppName(s) && (isPoolApp(s) || !EXCLUDE_APP.test(s))
}

/** Pool apps need a fresh name (machine-pool.ts POOL_APP_NAME_RE, osborn-pool-<hex>); derived from the source, so a rerun finds its own app. */
export function newPoolAppName(src: string): string {
  return 'osborn-pool-' + createHash('sha256').update(src).digest('hex').slice(0, 12)
}

/** The new-org app a source app is replicated into: the override, else the pool hash name or the suffix rule. */
export function dstAppFor(src: string, namemap: NameMap = {}, suffix = DST_SUFFIX): string | null {
  return namemap[src] ?? (isPoolApp(src) ? newPoolAppName(src) : resolveDstApp(src, {}, suffix))
}

export interface FleetApp {
  app: string
  kind: 'sprite' | 'pool'
  machines: number
  image: string
  sandboxImage: boolean
}

/** Enumerate the source org's sprite and pool apps. */
export async function enumerateFleet(d: MigrationDeps, srcOrg: string, srcToken: string): Promise<FleetApp[]> {
  const list = await d.fly('GET', `/apps?org_slug=${encodeURIComponent(srcOrg)}`, srcToken)
  must(list, 'list fleet apps')
  const rows: any[] = list.data?.apps ?? (Array.isArray(list.data) ? list.data : [])
  const out: FleetApp[] = []
  for (const row of rows) {
    const app = String(row?.name ?? '')
    if (!isFleetApp(app)) continue
    const pool = isPoolApp(app)
    const ms = await listMachines(d, app, srcToken)
    const image = String(ms[0]?.config?.image ?? '')
    out.push({ app, kind: pool ? 'pool' : 'sprite', machines: ms.length, image, sandboxImage: image.includes('osborn-sandbox') })
  }
  return out
}

/** Throw on a non-2xx Fly answer; `tolerate` is the one expected failure (already exists). Never echoes a token. */
function must(r: { status: number; data: any }, what: string, tolerate?: RegExp): void {
  if (r.status >= 200 && r.status < 300) return
  if (tolerate && r.status === 422 && tolerate.test(JSON.stringify(r.data ?? ''))) return
  throw new Error(`${what} failed (HTTP ${r.status})`)
}

export async function listMachines(d: MigrationDeps, app: string, token: string): Promise<any[]> {
  const ms = await dstMachines(d, app, token)
  if (!ms) throw new Error(`list machines for ${app} failed (HTTP 404)`)
  return ms
}

/** A destination app's machines, or null when the app does not exist (404). Any other failure throws. */
async function dstMachines(d: MigrationDeps, app: string, token: string): Promise<any[] | null> {
  const r = await d.fly('GET', `/apps/${app}/machines`, token)
  if (r.status === 404) return null
  must(r, `list machines for ${app}`)
  return Array.isArray(r.data) ? r.data : []
}

/** Machine metadata key the confirm run sets on a destination app once its pull is verified; the cutover requires it. */
export const VERIFIED_KEY = 'migration_verified'

/** Set (a timestamp) or clear the verified mark on every machine of a destination app. Metadata writes do not restart a machine. */
export async function setVerified(d: MigrationDeps, app: string, token: string, at: string | null): Promise<void> {
  for (const m of (await dstMachines(d, app, token)) ?? []) {
    if (!at && !m?.config?.metadata?.[VERIFIED_KEY]) continue // nothing to clear: no DELETE of an absent key
    const path = `/apps/${app}/machines/${m.id}/metadata/${VERIFIED_KEY}`
    must(at ? await d.fly('POST', path, token, { value: at }) : await d.fly('DELETE', path, token), `${at ? 'mark' : 'unmark'} ${app} verified`)
  }
}

/** How long a verified mark lets the cutover flip: writes users make on the old machines after the pull are lost. */
export const VERIFIED_MAX_AGE_H = 48

/** Whether a destination app is ready to flip onto: missing (no app or no machine), unverified, stale (marked too long ago), or verified on every machine. */
export async function verifiedState(d: MigrationDeps, app: string, token: string, nowMs = Date.now()): Promise<'missing' | 'unverified' | 'stale' | 'verified'> {
  const ms = await dstMachines(d, app, token)
  if (!ms?.length) return 'missing'
  const marks = ms.map((m) => m?.config?.metadata?.[VERIFIED_KEY])
  if (!marks.every(Boolean)) return 'unverified'
  const fresh = marks.every((t) => { const at = Date.parse(String(t)); return Number.isFinite(at) && nowMs - at <= VERIFIED_MAX_AGE_H * 3600_000 && at <= nowMs + 60_000 })
  return fresh ? 'verified' : 'stale'
}

/** Prefer the /workspace-mounted machine. */
function workspaceMachine(ms: any[]): any | undefined {
  return ms.find((m) => (m?.config?.mounts ?? []).some((mt: any) => mt.path === '/workspace')) ?? ms[0]
}

export interface ReplicateResult {
  src: string
  dst: string
  machines: { src: string; dst: string | null; volume: string | null }[]
}

/** App, shared IPs, volume sized to source, machine on the new image, env copied with the swaps. */
export async function replicateApp(
  d: MigrationDeps,
  t: MigrationTokens,
  src: string,
  opts: MigrationOpts = DEFAULT_OPTS,
  dstOverride?: string,
): Promise<ReplicateResult> {
  if (!isFleetApp(src)) throw new Error('bad app name')
  const dst = dstOverride ?? dstAppFor(src, {}, opts.suffix)
  if (!isAppName(dst) || isPoolApp(dst) !== isPoolApp(src)) throw new Error('bad dest app name')
  const ms = await listMachines(d, src, t.src)
  if (!ms.length) throw new Error(`no source machines for ${src}`)
  if (!String(ms[0].config?.image ?? '').includes('osborn-sandbox')) throw new Error(`${src} runs a non-sandbox image`)

  const taken = /taken|already|exists/i
  must(await d.fly('POST', '/apps', t.dst, { app_name: dst }), `create app ${dst}`, taken)
  must(await d.fly('POST', `/apps/${dst}/ip_assignments`, t.dst, { type: 'shared_v4' }), `allocate IPv4 for ${dst}`, taken)
  must(await d.fly('POST', `/apps/${dst}/ip_assignments`, t.dst, { type: 'v6' }), `allocate IPv6 for ${dst}`, taken)

  // A rerun after a partial failure must not add a second volume and machine.
  const existing = await listMachines(d, dst, t.dst)
  if (existing.length) {
    return { src, dst, machines: existing.map((e: any) => ({ src: '', dst: e.id ?? null, volume: null })) }
  }
  // A volume left by a rerun whose machine create failed is reused, not orphaned.
  const dstVols = await d.fly('GET', `/apps/${dst}/volumes`, t.dst)
  must(dstVols, `list volumes for ${dst}`)
  const spare: any[] = (Array.isArray(dstVols.data) ? dstVols.data : []).filter((v: any) => !v.attached_machine_id)

  const vols = await d.fly('GET', `/apps/${src}/volumes`, t.src)
  must(vols, `list volumes for ${src}`)
  const byId = new Map<string, any>((Array.isArray(vols.data) ? vols.data : []).map((v: any) => [v.id, v]))
  const image = `registry.fly.io/${opts.dstSandboxApp}:${opts.imageVer}`
  const result: ReplicateResult = { src, dst, machines: [] }

  for (const m of ms) {
    const cfg = JSON.parse(JSON.stringify(m.config ?? {}))
    const region = m.region ?? 'iad'
    let volume: string | null = null
    if (cfg.mounts?.length) {
      const size = byId.get(cfg.mounts[0].volume)?.size_gb ?? 20
      const name = cfg.mounts[0].name ?? 'workspace'
      const at = spare.findIndex((v) => v.name === name && (!v.region || v.region === region))
      if (at >= 0) {
        volume = spare.splice(at, 1)[0].id ?? null
      } else {
        const v = await d.fly('POST', `/apps/${dst}/volumes`, t.dst, { name, size_gb: size, region, encrypted: true })
        must(v, `create volume for ${dst}`)
        volume = v.data?.id ?? null
      }
      if (!volume) throw new Error(`volume create failed for ${dst}`)
      for (const mt of cfg.mounts) mt.volume = volume
    }
    cfg.image = image
    delete cfg.metadata?.[VERIFIED_KEY] // a source that was an earlier migration's target carries its mark: a new machine starts unverified
    const env: Record<string, string> = cfg.env ?? {}
    for (const k of Object.keys(env)) if (STRIP_ENV(k)) delete env[k]
    if ('FLY_API_TOKEN' in env) env.FLY_API_TOKEN = t.dst
    cfg.env = env
    const made = await d.fly('POST', `/apps/${dst}/machines`, t.dst, { region, config: cfg })
    must(made, `create machine for ${dst}`)
    result.machines.push({ src: m.id, dst: made.data?.id ?? null, volume })
  }
  return result
}

async function wake(d: MigrationDeps, app: string, token: string): Promise<boolean> {
  await d.ping(`https://${app}.fly.dev/sessions/manifest`).catch(() => {})
  const ms = await listMachines(d, app, token)
  if (!ms.length) return false
  for (let i = 0; i < (d.pollTries ?? 36); i++) {
    const r = await d.fly('GET', `/apps/${app}/machines/${ms[0].id}`, token)
    if (r.data?.state === 'started') return true
    await d.sleep(5000)
  }
  return false
}

async function exec(
  d: MigrationDeps, app: string, token: string, cmd: string, timeout = 120,
): Promise<{ stdout: string; exitCode: number | null }> {
  const m = workspaceMachine(await listMachines(d, app, token))
  if (!m) return { stdout: '', exitCode: 1 }
  const r = await d.fly('POST', `/apps/${app}/machines/${m.id}/exec`, token, { command: ['sh', '-c', cmd], timeout })
  if (r.status < 200 || r.status >= 300) return { stdout: '', exitCode: null }
  return { stdout: String(r.data?.stdout ?? ''), exitCode: r.data?.exit_code ?? 0 }
}

async function sourceSyncToken(d: MigrationDeps, app: string, srcToken: string): Promise<string | null> {
  for (const m of await listMachines(d, app, srcToken)) {
    const t = m.config?.env?.OSBORN_SYNC_TOKEN
    if (t) return t
  }
  const out = await exec(d, app, srcToken, 'printenv OSBORN_SYNC_TOKEN', 30)
  // A failed exec is not a dormant machine: say so instead of letting its data be skipped.
  if (out.exitCode === null) throw new Error(`could not read the sync token of ${app}`)
  return out.stdout.trim() || null
}

const countCmd = "find /workspace/.claude/projects -name '*.jsonl' 2>/dev/null | wc -l"

/** The only skip that is fine: a machine with no sync token has nothing to pull and self-heals. */
export const DORMANT_REASON = 'no reachable sync token (dormant)'

export interface PullResult {
  src: string
  dst: string
  /** running: the transfer is still going, ask again with pullFinish. */
  status: 'ok' | 'failed' | 'skipped' | 'running'
  reason?: string
  credentialsCopied: string[]
  parity?: { src: number; dst: number; equal: boolean }
}

/** Start the machine-to-machine pull: the dest downloads the export to a file, then extracts it, in the background. */
export async function pullStart(
  d: MigrationDeps, t: MigrationTokens, src: string, dst: string,
): Promise<PullResult> {
  if (!isFleetApp(src) || !isAppName(dst) || isPoolApp(dst) !== isPoolApp(src)) throw new Error('bad app name')
  const base: PullResult = { src, dst, status: 'skipped', credentialsCopied: [] }
  if (!(await wake(d, src, t.src))) return { ...base, reason: 'source did not wake' }
  const tok = await sourceSyncToken(d, src, t.src)
  // Dormant machine: no token anywhere. It self-heals, nothing to pull.
  if (!tok) return { ...base, reason: DORMANT_REASON }
  if (!/^[A-Za-z0-9._~+=-]+$/.test(tok)) return { ...base, reason: 'sync token has unexpected characters' }
  if (!(await wake(d, dst, t.dst))) return { ...base, reason: 'dest did not wake' }

  await exec(d, dst, t.dst, `printf %s '${tok}' > /tmp/srctok; chmod 600 /tmp/srctok; rm -f /tmp/m2m.done`, 30)
  const pull =
    `nohup sh -c 'T=$(cat /tmp/srctok); mkdir -p /workspace/.claude && ` +
    `curl -s -m 1200 -H "Authorization: Bearer $T" https://${src}.fly.dev/sessions/export -o /workspace/_exp.tgz ` +
    `&& tar xzf /workspace/_exp.tgz -C /workspace/.claude && rm -f /workspace/_exp.tgz ` +
    `&& echo OK > /tmp/m2m.done || echo FAIL > /tmp/m2m.done; rm -f /tmp/srctok' >/dev/null 2>&1 & echo LAUNCHED`
  const launched = await exec(d, dst, t.dst, pull, 30)
  if (launched.exitCode !== 0) return { ...base, status: 'failed', reason: 'could not start the transfer' }
  return { ...base, status: 'running' }
}

/** One look at a started pull: running, failed, or (done) the Claude login copy and the session parity. */
export async function pullFinish(
  d: MigrationDeps, t: MigrationTokens, src: string, dst: string,
): Promise<PullResult> {
  if (!isFleetApp(src) || !isAppName(dst) || isPoolApp(dst) !== isPoolApp(src)) throw new Error('bad app name')
  const base: PullResult = { src, dst, status: 'running', credentialsCopied: [] }
  const done = (await exec(d, dst, t.dst, 'cat /tmp/m2m.done 2>/dev/null', 20)).stdout.trim()
  if (done !== 'OK' && done !== 'FAIL') return base
  if (done === 'FAIL') {
    await exec(d, dst, t.dst, 'rm -f /tmp/srctok', 30).catch(() => {})
    return { ...base, status: 'failed', reason: 'download or extract failed' }
  }

  const credentialsCopied: string[] = []
  for (const f of CREDENTIAL_FILES) {
    const b64 = (await exec(d, src, t.src, `base64 -w0 ${f} 2>/dev/null`, 30)).stdout.trim()
    if (!b64 || !/^[A-Za-z0-9+/=]+$/.test(b64)) continue
    const dir = f.slice(0, f.lastIndexOf('/'))
    const w = await exec(d, dst, t.dst, `mkdir -p ${dir}; printf %s '${b64}' | base64 -d > ${f} && chmod 600 ${f}`, 30)
    if (w.exitCode === 0) credentialsCopied.push(f.slice(f.lastIndexOf('/') + 1))
  }

  const n = async (app: string, token: string) => parseInt((await exec(d, app, token, countCmd, 40)).stdout.trim(), 10) || 0
  const [a, b] = [await n(src, t.src), await n(dst, t.dst)]
  return { ...base, status: 'ok', credentialsCopied, parity: { src: a, dst: b, equal: a === b } }
}

/** Start the pull and wait for it here: for a script or a test; the route starts and polls instead, so no request lasts long. */
export async function pullData(
  d: MigrationDeps, t: MigrationTokens, src: string, dst: string,
): Promise<PullResult> {
  const started = await pullStart(d, t, src, dst)
  if (started.status !== 'running') return started
  for (let i = 0; i < (d.pollTries ?? 180); i++) {
    const r = await pullFinish(d, t, src, dst)
    if (r.status !== 'running') return r
    await d.sleep(10000)
  }
  await exec(d, dst, t.dst, 'rm -f /tmp/srctok', 30).catch(() => {})
  return { src, dst, status: 'failed', reason: 'timed out', credentialsCopied: [] }
}

/** Per-machine migration state for the fleet view: replicated? data in parity? */
export async function parityReport(
  d: MigrationDeps, t: MigrationTokens, pairs: { src: string; dst: string }[],
): Promise<{ src: string; dst: string; replicated: boolean }[]> {
  const out = []
  for (const p of pairs) {
    if (!isAppName(p.src) || !isAppName(p.dst)) continue
    // A missing dest app answers 404: not replicated yet. Any other failure (bad token, outage) throws.
    out.push({ ...p, replicated: !!(await dstMachines(d, p.dst, t.dst))?.length })
  }
  return out
}

/** The real Fly Machines API and HTTP, for the routes. */
export function liveDeps(): MigrationDeps {
  return {
    fly: async (method, path, token, body) => (await import('./machines')).flyRequest(method, `/v1${path}`, body, token),
    ping: async (url) => { await fetch(url, { signal: AbortSignal.timeout(10_000) }) },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  }
}
