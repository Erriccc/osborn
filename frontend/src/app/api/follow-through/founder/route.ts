import { NextResponse } from 'next/server'
import { FOUNDER_ANSWER_MAX, listFounderQueue, postFounderAnswer } from '@/lib/github-issue-mirror'
import { authorizeAccount, authorizeRepo } from '@/lib/follow-through-auth'
import { bearerToken } from '@/lib/sync-token-auth'

/**
 * POST /api/follow-through/founder — the needs:founder queue for the voice conversation (#885). Same auth as
 * /api/follow-through (an admin account's machine, a repo the server's token can push to).
 *   `{ repo, action: 'list', since? }`  -> `{ items: FounderItem[] }`, or 503 when GitHub cannot be read.
 *   `{ repo, action: 'answer', number, text }` -> `{ url, labelRemoved, asBot }`: posts the spoken answer as a comment
 *   (the new comment re-triggers the worker) and removes the label. The agent calls it only after a spoken yes.
 */
export async function POST(request: Request) {
  const token = bearerToken(request)
  if (token.length < 16) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const raw = await request.text()
  if (raw.length > 8192) return NextResponse.json({ error: 'body too large' }, { status: 413 })
  let body: { repo?: unknown; action?: unknown; since?: unknown; number?: unknown; text?: unknown } = {}
  try { body = JSON.parse(raw) } catch {}
  const { repo, action } = body
  if (typeof repo !== 'string' || repo.length > 140 || (action !== 'list' && action !== 'answer')) return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  const account = await authorizeAccount(token)
  if ('refusal' in account) return account.refusal
  const access = await authorizeRepo(repo)
  if ('refusal' in access) return access.refusal
  if (action === 'list') {
    const items = await listFounderQueue(repo, typeof body.since === 'string' ? body.since : null)
    if (!items) return NextResponse.json({ error: 'github unavailable' }, { status: 503 })
    return NextResponse.json({ items })
  }
  const { number, text } = body
  if (!Number.isInteger(number) || (number as number) < 1 || typeof text !== 'string' || !text.trim() || text.length > FOUNDER_ANSWER_MAX) return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  const r = await postFounderAnswer(repo, number as number, text.trim())
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 502 })
  return NextResponse.json({ url: r.url, labelRemoved: r.labelRemoved, asBot: r.asBot })
}
