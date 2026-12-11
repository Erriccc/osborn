/**
 * One-time sign-in code from the TEST account's inbox (#311). The owner allowed
 * tests to read that inbox (2026-12-03), so the engine can finish the email-code
 * sign-in itself. The code goes from the mailbox straight into the page's code
 * field: it is not in the reply or the logs (the streamed tab does show it while it is typed), and nothing here names the
 * account (the address comes from OSBORN_TEST_EMAIL, as for mint-profile).
 *
 * Backend: Gmail API, read-only, one mailbox the account's mail is delivered to:
 *   OSBORN_TEST_INBOX_CLIENT_ID / _CLIENT_SECRET / _REFRESH_TOKEN  (gmail.readonly)
 */

/** The 6-digit code in a sign-in mail, or null. Digits glued to other digits (a 7+ digit run) are not a code. */
export function extractCode(text: string): string | null {
  const m = text.match(/(?<![0-9])([0-9]{6})(?![0-9])/)
  return m ? m[1] : null
}

export interface InboxMessage { internalDateMs: number; text: string }

/** The newest code in messages that arrived at or after `sinceMs` (clock skew slack included by the caller). */
export function pickCode(messages: InboxMessage[], sinceMs: number, skip?: string | null): string | null {
  const fresh = messages.filter((m) => m.internalDateMs >= sinceMs).sort((a, b) => b.internalDateMs - a.internalDateMs)
  for (const m of fresh) { const c = extractCode(m.text); if (c && c !== skip) return c }
  return null
}

export const inboxConfigured = () =>
  !!(process.env.OSBORN_TEST_INBOX_CLIENT_ID && process.env.OSBORN_TEST_INBOX_CLIENT_SECRET && process.env.OSBORN_TEST_INBOX_REFRESH_TOKEN)

let cached: { token: string; until: number } | null = null
async function accessToken(): Promise<string> {
  if (cached && cached.until > Date.now()) return cached.token
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.OSBORN_TEST_INBOX_CLIENT_ID!, client_secret: process.env.OSBORN_TEST_INBOX_CLIENT_SECRET!,
      refresh_token: process.env.OSBORN_TEST_INBOX_REFRESH_TOKEN!, grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(15000),
  })
  if (!r.ok) throw new Error(`inbox token refused (${r.status})`)
  const j = await r.json()
  cached = { token: j.access_token, until: Date.now() + Math.max(0, (Number(j.expires_in) || 0) - 60) * 1000 }
  return j.access_token
}

/** Recent mails (newest first, at most 5) from the last 10 minutes, as plain text (snippet + subject). */
async function recentMessages(deadlineMs = Date.now() + 60000): Promise<InboxMessage[]> {
  const sig = () => AbortSignal.timeout(Math.max(1, Math.min(15000, deadlineMs - Date.now())))
  const tok = await accessToken()
  const h = { Authorization: `Bearer ${tok}` }
  const list = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=5&q=' + encodeURIComponent(process.env.OSBORN_TEST_INBOX_QUERY || 'newer_than:10m'), { headers: h, signal: sig() })
  if (!list.ok) throw new Error(`inbox list failed (${list.status})`)
  const ids: string[] = ((await list.json()).messages ?? []).map((m: any) => m.id)
  const out: InboxMessage[] = []
  for (const id of ids) {
    const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=Subject`, { headers: h, signal: sig() })
    if (!r.ok) continue
    const j = await r.json()
    const subject = (j.payload?.headers ?? []).find((x: any) => String(x.name).toLowerCase() === 'subject')?.value ?? ''
    out.push({ internalDateMs: Number(j.internalDate) || 0, text: `${subject}\n${j.snippet ?? ''}` })
  }
  return out
}

/** The last inbox failure (no secrets), for the failure reply. */
export let lastInboxError = ''

/** Poll until a code newer than `sinceMs` shows up (default 60 s, every 3 s), never `skip` (the last code used). Null on timeout. */
export async function waitForCode(sinceMs: number, timeoutMs = 60000, fetchMessages: (deadlineMs: number) => Promise<InboxMessage[]> = recentMessages, skip?: string | null): Promise<string | null> {
  const end = Date.now() + timeoutMs
  lastInboxError = ''
  for (;;) {
    const code = pickCode(await fetchMessages(end).catch((e) => { lastInboxError = String(e?.message ?? e).slice(0, 100); return [] }), sinceMs, skip)
    if (code) return code
    if (Date.now() + 3000 > end) return null
    await new Promise((r) => setTimeout(r, 3000))
  }
}
