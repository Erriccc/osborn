/**
 * agent-fetch.ts — one call to a user machine's agent API with a hard timeout (shared by the admin secrets route and
 * the GitHub webhook nudge): one unreachable machine must not hang a fleet request. Server-only.
 */
export interface InstanceRow { user_id: string; sandbox_id: string | null; sync_token: string | null }

export async function agentFetch(agentUrl: string, token: string, init: RequestInit & { path: string }, timeoutMs = 15_000) {
  try {
    const res = await fetch(`${agentUrl}${init.path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    })
    const body = await res.json().catch(() => null)
    return { ok: res.ok, status: res.status, body }
  } catch (e) {
    const name = (e as Error).name
    return { ok: false, status: 0, body: null, error: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : (e as Error).message }
  }
}
