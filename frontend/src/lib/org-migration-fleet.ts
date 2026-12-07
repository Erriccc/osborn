/**
 * Fly cross-org fleet migration steps (#862, part of #507). Server-only; the admin routes under
 * /api/admin/org-migration/* call these. Reference: .claude/skills/org-migration/scripts/migrate.py.
 *
 * Every Fly call goes through an injected `FlyApi`, so a test fakes the whole API. The two org
 * tokens only travel in the request body and in Authorization headers: nothing here logs or
 * returns them.
 */
import { randomBytes } from 'node:crypto'
import { DST_SUFFIX, resolveDstApp } from './org-migration'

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

export function isPoolApp(name: string): boolean {
  return /-pool-/.test(name)
}

/** Fresh pool names must match machine-pool.ts POOL_APP_NAME_RE (osborn-pool-<hex>). */
export function newPoolAppName(): string {
  return 'osborn-pool-' + randomBytes(6).toString('hex')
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
    if (!app.startsWith('osborn-') || !isAppName(app)) continue
    const pool = isPoolApp(app)
    if (!pool && EXCLUDE_APP.test(app)) continue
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

async function listMachines(d: MigrationDeps, app: string, token: string): Promise<any[]> {
  const r = await d.fly('GET', `/apps/${app}/machines`, token)
  must(r, `list machines for ${app}`)
  return Array.isArray(r.data) ? r.data : []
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
  if (!isAppName(src)) throw new Error('bad app name')
  const dst = dstOverride ?? (isPoolApp(src) ? newPoolAppName() : resolveDstApp(src, {}, opts.suffix))
  if (!isAppName(dst)) throw new Error('bad dest app name')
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
      const v = await d.fly('POST', `/apps/${dst}/volumes`, t.dst, {
        name: cfg.mounts[0].name ?? 'workspace', size_gb: size, region, encrypted: true,
      })
      must(v, `create volume for ${dst}`)
      volume = v.data?.id ?? null
      if (!volume) throw new Error(`volume create failed for ${dst}`)
      for (const mt of cfg.mounts) mt.volume = volume
    }
    cfg.image = image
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
  return { stdout: String(r.data?.stdout ?? ''), exitCode: r.data?.exit_code ?? null }
}

async function sourceSyncToken(d: MigrationDeps, app: string, srcToken: string): Promise<string | null> {
  for (const m of await listMachines(d, app, srcToken)) {
    const t = m.config?.env?.OSBORN_SYNC_TOKEN
    if (t) return t
  }
  const out = await exec(d, app, srcToken, 'printenv OSBORN_SYNC_TOKEN', 30)
  return out.stdout.trim() || null
}

const countCmd = "find /workspace/.claude/projects -name '*.jsonl' 2>/dev/null | wc -l"

export interface PullResult {
  src: string
  dst: string
  status: 'ok' | 'failed' | 'skipped'
  reason?: string
  credentialsCopied: string[]
  parity?: { src: number; dst: number; equal: boolean }
}

/** Machine-to-machine pull: the dest downloads the export to a file, then extracts it. */
export async function pullData(
  d: MigrationDeps, t: MigrationTokens, src: string, dst: string,
): Promise<PullResult> {
  if (!isAppName(src) || !isAppName(dst)) throw new Error('bad app name')
  const base: PullResult = { src, dst, status: 'skipped', credentialsCopied: [] }
  if (!(await wake(d, src, t.src))) return { ...base, reason: 'source did not wake' }
  const tok = await sourceSyncToken(d, src, t.src)
  // Dormant machine: no token anywhere. It self-heals, nothing to pull.
  if (!tok) return { ...base, reason: 'no reachable sync token (dormant)' }
  if (!/^[A-Za-z0-9._~+=-]+$/.test(tok)) return { ...base, reason: 'sync token has unexpected characters' }
  if (!(await wake(d, dst, t.dst))) return { ...base, reason: 'dest did not wake' }

  await exec(d, dst, t.dst, `printf %s '${tok}' > /tmp/srctok; chmod 600 /tmp/srctok; rm -f /tmp/m2m.done`, 30)
  const pull =
    `nohup sh -c 'T=$(cat /tmp/srctok); mkdir -p /workspace/.claude && ` +
    `curl -s -m 1200 -H "Authorization: Bearer $T" https://${src}.fly.dev/sessions/export -o /workspace/_exp.tgz ` +
    `&& tar xzf /workspace/_exp.tgz -C /workspace/.claude && rm -f /workspace/_exp.tgz ` +
    `&& echo OK > /tmp/m2m.done || echo FAIL > /tmp/m2m.done; rm -f /tmp/srctok' >/dev/null 2>&1 & echo LAUNCHED`
  await exec(d, dst, t.dst, pull, 30)

  let done = ''
  for (let i = 0; i < (d.pollTries ?? 180); i++) {
    done = (await exec(d, dst, t.dst, 'cat /tmp/m2m.done 2>/dev/null', 20)).stdout.trim()
    if (done === 'OK' || done === 'FAIL') break
    await d.sleep(10000)
  }
  if (done !== 'OK') await exec(d, dst, t.dst, 'rm -f /tmp/srctok', 30).catch(() => {})
  if (done !== 'OK') return { ...base, status: 'failed', reason: done === 'FAIL' ? 'download or extract failed' : 'timed out' }

  const credentialsCopied: string[] = []
  for (const f of CREDENTIAL_FILES) {
    const b64 = (await exec(d, src, t.src, `base64 -w0 ${f} 2>/dev/null`, 30)).stdout.trim()
    if (!b64 || !/^[A-Za-z0-9+/=]+$/.test(b64)) continue
    const dir = f.slice(0, f.lastIndexOf('/'))
    await exec(d, dst, t.dst, `mkdir -p ${dir}; printf %s '${b64}' | base64 -d > ${f} && chmod 600 ${f}`, 30)
    credentialsCopied.push(f.slice(f.lastIndexOf('/') + 1))
  }

  const n = async (app: string, token: string) => parseInt((await exec(d, app, token, countCmd, 40)).stdout.trim(), 10) || 0
  const [a, b] = [await n(src, t.src), await n(dst, t.dst)]
  return { ...base, status: 'ok', credentialsCopied, parity: { src: a, dst: b, equal: a === b } }
}

/** Per-machine migration state for the fleet view: replicated? data in parity? */
export async function parityReport(
  d: MigrationDeps, t: MigrationTokens, pairs: { src: string; dst: string }[],
): Promise<{ src: string; dst: string; replicated: boolean }[]> {
  const out = []
  for (const p of pairs) {
    if (!isAppName(p.src) || !isAppName(p.dst)) continue
    // A missing dest app answers 404: not replicated yet. Any other failure (bad token, outage) throws.
    const r = await d.fly('GET', `/apps/${p.dst}/machines`, t.dst)
    if (r.status !== 404) must(r, `list machines for ${p.dst}`)
    out.push({ ...p, replicated: Array.isArray(r.data) && r.data.length > 0 })
  }
  return out
}

/** The real Fly Machines API and HTTP, for the routes. */
export function liveDeps(): MigrationDeps {
  return {
    fly: async (method, path, token, body) => {
      const res = await fetch(`https://api.machines.dev/v1${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(180_000),
      })
      const text = await res.text()
      let data: any = text
      try { data = JSON.parse(text) } catch { /* keep text */ }
      return { status: res.status, data }
    },
    ping: async (url) => { await fetch(url, { signal: AbortSignal.timeout(10_000) }) },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  }
}
