import { NextResponse } from 'next/server'
import { FOUNDER_ANSWER_MAX, listFounderQueue, postFounderAnswer } from '@/lib/github-issue-mirror'
import { authorizeAccount, authorizeRepo } from '@/lib/follow-through-auth'
import { readWorkSnapshot, releaseItem, takeItem } from '@/lib/work-queue'
import { bearerToken } from '@/lib/sync-token-auth'

/**
 * POST /api/follow-through/founder — the needs:founder queue for the voice conversation (#885). Same auth as
 * /api/follow-through (an admin account's machine, a repo the server's token can push to).
 *   `{ repo, action: 'list', since? }`  -> `{ items: FounderItem[] }`, or 503 when GitHub cannot be read.
 *   `{ repo, action: 'read', since? }` -> `{ items, queue }`: both reads in one pass (one GraphQL call plus one Actions list call): what waits on the owner (an unanswered "Question for owner:" comment or the label) and the work queue (#993).
 *   `{ repo, action: 'queue' }` -> `{ items: WorkQueueItem[] }`: failing PRs, queued agent runs and runs stopped without a hand-off (#993).
 *   `{ repo, action: 'take', number, runId? }` -> `{ commented, cancelled }`: the "taken locally" comment, and a queued run cancelled.
 *   `{ repo, action: 'release', number, text, runId? }` -> `{ ok, restarted }`: the hand-off comment, and the run the take cancelled re-run.
 *   `{ repo, action: 'answer', number, text }` -> `{ url, labelRemoved, asBot }`: posts the spoken answer as a comment
 *   (the new comment re-triggers the worker) and removes the label. The agent calls it only after a yes (spoken or typed).
 */
export async function POST(request: Request) {
  const token = bearerToken(request)
  if (token.length < 16) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const raw = await request.text()
  if (raw.length > 8192) return NextResponse.json({ error: 'body too large' }, { status: 413 })
  let body: { repo?: unknown; action?: unknown; since?: unknown; number?: unknown; text?: unknown; runId?: unknown } = {}
  try { body = JSON.parse(raw) } catch {}
  const { repo, action } = body
  if (typeof repo !== 'string' || repo.length > 140 || !['list', 'answer', 'queue', 'read', 'take', 'release'].includes(action as string)) return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  const account = await authorizeAccount(token)
  if ('refusal' in account) return account.refusal
  const auth = await authorizeRepo(repo)
  if ('refusal' in auth) return auth.refusal
  const posInt = (v: unknown): number | undefined => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : undefined)
  if (action === 'queue' || action === 'read') {
    const snap = await readWorkSnapshot(repo, { since: action === 'read' && typeof body.since === 'string' ? body.since : null })
    if (!snap) return NextResponse.json({ error: 'github unavailable' }, { status: 503 })
    return NextResponse.json(action === 'read' ? { items: snap.questions, queue: snap.queue } : { items: snap.queue })
  }
  if (action === 'take') {
    const number = posInt(body.number), runId = posInt(body.runId)
    if (!number) return NextResponse.json({ error: 'invalid request' }, { status: 400 })
    const r = await takeItem(repo, { number, runId }, fetch, auth.repoPrivate)
    return r.ok ? NextResponse.json({ commented: r.commented, cancelled: r.cancelled }) : NextResponse.json({ error: r.error }, { status: r.error === 'already taken' ? 409 : 502 })
  }
  if (action === 'release') {
    const number = posInt(body.number)
    if (!number || typeof body.text !== 'string' || body.text.length > 1000) return NextResponse.json({ error: 'invalid request' }, { status: 400 })
    const r = await releaseItem(repo, number, body.text, fetch, auth.repoPrivate, posInt(body.runId))
    return r.ok ? NextResponse.json({ ok: true, restarted: r.restarted === true }) : NextResponse.json({ error: r.error }, { status: 502 })
  }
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
