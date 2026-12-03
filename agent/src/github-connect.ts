/**
 * github-connect.ts — the user's own GitHub login, asked for inline in the chat (#463).
 *
 * GitHub's device flow: POST /login/device/code gives a one-time code and a page to type it on;
 * the agent polls /login/oauth/access_token until the user approves. The token is the user's own,
 * kept on this machine (`$OSBORN_HOME/github-token.json`, mode 0600), never sent to the model, a log
 * or the transcript. A revoked token (GitHub answers 401 on /user) is deleted, so the card appears again.
 *
 * The client id is a public value of Osborn's GitHub App (`OSBORN_GITHUB_CLIENT_ID`, #724); unset means
 * the feature is off and `startConnect` says so. No scopes are asked for: a GitHub App's access is what
 * the user installed it on.
 *
 * Pure of the room: callers pass `emit` and `fetch`, and the tests drive it with fakes.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export type GithubConnectEvent =
  | { state: 'code'; userCode: string; verificationUri: string; expiresInSec: number; reason?: string; repo?: string }
  | { state: 'connected'; login: string }
  | { state: 'denied' | 'expired' | 'unavailable' | 'error'; message: string }

const DEVICE_URL = 'https://github.com/login/device/code'
const TOKEN_URL = 'https://github.com/login/oauth/access_token'
const USER_URL = 'https://api.github.com/user'
const GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const MAX_REASON = 120

export const tokenFile = (home = process.env.OSBORN_HOME || join(homedir(), '.osborn')) => join(home, 'github-token.json')
export const githubClientId = (env = process.env) => (env.OSBORN_GITHUB_CLIENT_ID || '').trim()

export function readToken(file = tokenFile()): string | null {
  try {
    const t = JSON.parse(readFileSync(file, 'utf8'))?.token
    return typeof t === 'string' && t.length >= 20 ? t : null
  } catch { return null }
}

export function saveToken(token: string, login: string, file = tokenFile()): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ token, login, savedAt: new Date().toISOString() }), { mode: 0o600 })
  try { chmodSync(file, 0o600) } catch {}
}

export function clearToken(file = tokenFile()): void {
  try { if (existsSync(file)) rmSync(file) } catch {}
}

/** What the card may show for why GitHub is needed: one short line, no control characters. */
export const cleanReason = (s: unknown): string | undefined => {
  const t = typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_REASON) : ''
  return t || undefined
}

/** The short sentence Osborn says aloud when the card appears; the code itself is read only on request. */
export const spokenConnectLine = (repo?: string): string =>
  `I need your GitHub login${repo ? ` to file this into ${repo}` : ''}. The card in the chat has a code and a link; say "read me the code" if you can't see it.`

/** The code, spoken one character at a time, for "read me the code". */
export const spokenCode = (userCode: string): string => userCode.split('').map((c) => (c === '-' ? 'dash' : c)).join(', ')

const form = (o: Record<string, string>) => new URLSearchParams(o).toString()
const post = (f: typeof fetch, url: string, body: Record<string, string>) =>
  f(url, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(body), signal: AbortSignal.timeout(15_000) })

/** The login behind a token: 'revoked' on 401, null when GitHub could not be asked (keep the token). */
export async function whoAmI(token: string, f: typeof fetch = fetch): Promise<string | 'revoked' | null> {
  try {
    const r = await f(USER_URL, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'osborn' }, signal: AbortSignal.timeout(10_000) })
    if (r.status === 401) return 'revoked'
    if (!r.ok) return null
    const login = ((await r.json().catch(() => null)) as { login?: unknown } | null)?.login
    return typeof login === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(login) ? login : null
  } catch { return null }
}

/**
 * The user's token when it still works. A revoked one is deleted (so the next need shows the card again);
 * a GitHub outage keeps it and returns it, since an outage is not a revocation.
 */
export async function validToken(f: typeof fetch = fetch, file = tokenFile()): Promise<string | null> {
  const token = readToken(file)
  if (!token) return null
  const who = await whoAmI(token, f)
  if (who === 'revoked') { clearToken(file); return null }
  return token
}

export interface ConnectDeps {
  fetch?: typeof fetch
  emit: (e: GithubConnectEvent) => void
  file?: string
  clientId?: string
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

export interface ConnectHandle { cancel: () => void; done: Promise<GithubConnectEvent> }

/** Starts the device flow. One flow at a time is the caller's rule (`activeConnect`). */
export function startConnect(deps: ConnectDeps, ask: { reason?: unknown; repo?: string } = {}): ConnectHandle {
  const f = deps.fetch ?? fetch
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  const now = deps.now ?? Date.now
  const file = deps.file ?? tokenFile()
  const clientId = deps.clientId ?? githubClientId()
  let cancelled = false
  const finish = (e: GithubConnectEvent) => { deps.emit(e); return e }

  const run = async (): Promise<GithubConnectEvent> => {
    if (!clientId) return finish({ state: 'unavailable', message: 'GitHub sign-in is not set up on this install.' })
    let start: any
    try {
      const r = await post(f, DEVICE_URL, { client_id: clientId })
      start = r.ok ? await r.json() : null
    } catch { start = null }
    if (!start || typeof start.device_code !== 'string' || typeof start.user_code !== 'string' || !/^https:\/\/github\.com\//.test(String(start.verification_uri))) {
      return finish({ state: 'error', message: 'GitHub did not answer. Try again in a moment.' })
    }
    const expiresIn = Math.min(Math.max(Number(start.expires_in) || 900, 60), 900)
    let interval = Math.min(Math.max(Number(start.interval) || 5, 1), 30)
    deps.emit({ state: 'code', userCode: start.user_code, verificationUri: start.verification_uri, expiresInSec: expiresIn, reason: cleanReason(ask.reason), repo: ask.repo })
    const deadline = now() + expiresIn * 1000
    while (!cancelled && now() < deadline) {
      await sleep(interval * 1000)
      if (cancelled) break
      let body: any = null
      try { body = await (await post(f, TOKEN_URL, { client_id: clientId, device_code: start.device_code, grant_type: GRANT })).json() } catch {}
      if (typeof body?.access_token === 'string') {
        const who = await whoAmI(body.access_token, f)
        if (typeof who !== 'string' || who === 'revoked') return finish({ state: 'error', message: 'GitHub accepted the code but the login could not be read. Try again.' })
        saveToken(body.access_token, who, file)
        return finish({ state: 'connected', login: who })
      }
      switch (body?.error) {
        case 'authorization_pending': break
        case 'slow_down': interval = Math.min(interval + 5, 60); break
        case 'expired_token': return finish({ state: 'expired', message: 'The code expired. Ask again and I will show a new one.' })
        case 'access_denied': return finish({ state: 'denied', message: 'GitHub login was declined. The item stays in your backlog.' })
        default: if (body?.error) return finish({ state: 'error', message: 'GitHub refused the login. Try again.' })
      }
    }
    return cancelled ? { state: 'error', message: 'cancelled' } : finish({ state: 'expired', message: 'The code expired. Ask again and I will show a new one.' })
  }
  return { cancel: () => { cancelled = true }, done: run() }
}
