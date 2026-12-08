// GitHub App installation tokens for the website's GitHub calls (#949). SERVER ONLY.
// An explicit GITHUB_TOKEN / GITHUB_PERSONAL_ACCESS_TOKEN still wins; otherwise, with the App's
// LOOP_APP_CLIENT_ID and LOOP_APP_PRIVATE_KEY set, a short-lived installation token is minted and
// cached in memory until about 5 minutes before it expires. Neither the key nor a token is logged.

import { createSign } from 'crypto'

const REFRESH_MARGIN_MS = 5 * 60 * 1000
const FETCH_TIMEOUT_MS = 10_000

export const GITHUB_API = 'https://api.github.com'

/** The request headers every GitHub call here shares. */
export function ghHeaders(tok: string, userAgent = 'voice-native-github-app'): Record<string, string> {
  return { Authorization: `Bearer ${tok}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': userAgent }
}

type Env = Record<string, string | undefined>
type Fetch = typeof fetch

const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url')

/** The explicit personal token, if one is set. */
export function explicitToken(env: Env = process.env): string | null {
  return (env.GITHUB_TOKEN || env.GITHUB_PERSONAL_ACCESS_TOKEN || '').trim() || null
}

/** The App's client id and private key, if both are set (a key stored with literal "\n" is accepted). */
export function appCredentials(env: Env = process.env): { clientId: string; privateKey: string } | null {
  const clientId = (env.LOOP_APP_CLIENT_ID || '').trim()
  const privateKey = (env.LOOP_APP_PRIVATE_KEY || '').trim().replace(/\\n/g, '\n')
  return clientId && privateKey ? { clientId, privateKey } : null
}

/** True when either source can produce a token. */
export const githubTokenConfigured = (env: Env = process.env): boolean => explicitToken(env) !== null || appCredentials(env) !== null

/** An RS256 app JWT: iss is the client id, iat backdated 60 s for clock drift, valid 9 minutes. */
export function signAppJwt(clientId: string, privateKey: string, nowMs: number = Date.now()): string {
  const now = Math.floor(nowMs / 1000)
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const body = b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: clientId }))
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey)
  return `${head}.${body}.${b64url(sig)}`
}

// One installation token per repo (each repo has its own installation).
const cached = new Map<string, { token: string; expiresAtMs: number; permissions: Record<string, string> }>()
const inflight = new Map<string, Promise<string | null>>()

/** `owner/repo` with GitHub's name characters and no `.`/`..` segment (the name goes into a request path). */
const safeRepo = (repo: string): boolean => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) && !repo.split('/').some((p) => /^\.+$/.test(p))

/** What GitHub granted the cached installation token for `repo` (empty when none is cached). */
export const appTokenPermissions = (repo: string): Record<string, string> => cached.get(repo)?.permissions ?? {}

/** Test hook: forget the cached installation token. */
export function resetAppTokenCache(): void { cached.clear(); inflight.clear() }

/** One fresh installation token for `repo`, narrowed to `permissions` (not cached), or null on any failure. */
export async function mintInstallationToken(creds: { clientId: string; privateKey: string }, repo: string, permissions: Record<string, string>, f: Fetch = fetch, nowMs: number = Date.now()): Promise<{ token: string; expiresAtMs: number; permissions: Record<string, string> } | null> {
  try {
    const headers = ghHeaders(signAppJwt(creds.clientId, creds.privateKey, nowMs))
    const inst = await f(`${GITHUB_API}/repos/${repo}/installation`, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!inst.ok) return null
    const id = ((await inst.json()) as { id?: unknown })?.id
    if (typeof id !== 'number') return null
    const res = await f(`${GITHUB_API}/app/installations/${id}/access_tokens`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ repositories: [repo.split('/')[1]], permissions }), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!res.ok) return null
    const data = (await res.json()) as { token?: unknown; expires_at?: unknown; permissions?: unknown }
    if (typeof data?.token !== 'string' || !data.token) return null
    const exp = typeof data.expires_at === 'string' ? Date.parse(data.expires_at) : NaN
    const granted = data.permissions && typeof data.permissions === 'object' ? (data.permissions as Record<string, string>) : {}
    return { token: data.token, expiresAtMs: Number.isFinite(exp) ? exp : nowMs + 55 * 60 * 1000, permissions: granted }
  } catch {
    return null
  }
}

async function mint(creds: { clientId: string; privateKey: string }, repo: string, f: Fetch, nowMs: number): Promise<string | null> {
  const t = await mintInstallationToken(creds, repo, { issues: 'write' }, f, nowMs)
  if (!t) return null
  cached.set(repo, t)
  return t.token
}

/**
 * The token for GitHub calls: the explicit override, else a cached or freshly minted installation token for
 * `repo`'s installation, else null. Concurrent callers share one mint.
 */
export async function githubToken(repo: string, env: Env = process.env, f: Fetch = fetch, nowMs: number = Date.now()): Promise<string | null> {
  const explicit = explicitToken(env)
  if (explicit) return explicit
  const creds = appCredentials(env)
  if (!creds || !safeRepo(repo)) return null
  const hit = cached.get(repo)
  if (hit && hit.expiresAtMs - REFRESH_MARGIN_MS > nowMs) return hit.token
  let p = inflight.get(repo)
  if (!p) { p = mint(creds, repo, f, nowMs).finally(() => inflight.delete(repo)); inflight.set(repo, p) }
  return p
}
