import { NextResponse } from 'next/server'
import { REPO, fileFollowUp, type FollowUpItem } from '@/lib/github-issue-mirror'
import { MAX_ITEMS, accountLimiter, cleanItem, mayFile } from '@/lib/follow-through'
import { authorizeAccount, authorizeRepo } from '@/lib/follow-through-auth'
import { bearerToken } from '@/lib/sync-token-auth'
import { serviceClient } from '@/lib/sandbox-claims'
import { linkedRepo, validProjectId } from '@/lib/project-repo'
import { securityScreen } from '@/lib/security-hold'

/**
 * POST /api/follow-through — file a voice session's open items as GitHub issues (#378, #653).
 *
 * Called by the agent's detached flush worker (agent/src/follow-through-client.ts):
 * `{ projectId, items: [{ key, kind, text, source, origin, turn? }] }`,
 * `Authorization: Bearer <sync token>`. The token names the machine, so the account
 * (same check as /api/phone/code). Only an admin account (ADMIN_EMAILS, lib/admin.ts) may file.
 * The repo is never taken from the request: it is the project's link in `project_repos`
 * (lib/project-repo.ts, written by /api/project-repo after the user confirmed it); with no
 * link the reply is 409 `needs link` and nothing reaches GitHub. The linked repo must still
 * be one the server's GitHub token can push to, with issues on (403 otherwise). An account
 * sends at most DAILY_ITEM_CAP items to GitHub per rolling 24h (429 once over). A private
 * repo takes every item. Into a public repo (or one whose visibility is unknown) only items
 * `mayFile` allows file (the user's own explicit asks, tested changes, parked tangents), and
 * only when `securityScreen` (lib/security-hold.ts: keyword screen, then a model check that
 * fails closed) releases them; everything else is `held` with `why: 'public'|'security'`, except an item the
 * model could not judge (no provider, error, timeout): that is `error`, posts nothing, and the next flush retries.
 * Replies `{ results: [{ key, action: 'created'|'updated'|'skipped'|'held'|'error', url?, why? }], repo }`
 * (`repo`: the linked repo, informational), or 503 when GitHub or Supabase is unavailable.
 * The GitHub token never leaves this server.
 */
const MAX_BODY = 32 * 1024
// Stop starting new GitHub work after this, so the reply lands inside the agent's 15s timeout;
// the rest come back as 'error' and stay open for the next flush.
const ROUTE_BUDGET_MS = 9_000

type Result = { key: string; action: 'created' | 'updated' | 'skipped' | 'held' | 'error'; url?: string; why?: 'security' | 'public' | 'unjudged' }

export async function POST(request: Request) {
  const token = bearerToken(request)
  if (token.length < 16) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const raw = await request.text()
  if (raw.length > MAX_BODY) return NextResponse.json({ error: 'body too large' }, { status: 413 })
  let body: { projectId?: unknown; repo?: unknown; items?: unknown } = {}
  try { body = JSON.parse(raw) } catch {}
  const { projectId, items } = body
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) {
    return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  }
  // An Osborn capture (#583) goes to Osborn's own fixed repo and never reads a project id (an older agent sends none).
  const captureOnly = items.every((it) => (it as { kind?: unknown } | null)?.kind === 'osborn_report')
  if (!captureOnly && !validProjectId(projectId)) {
    // An agent from before project links sends `{repo, items}`: say what to do instead of a bare 400.
    if (typeof body.repo === 'string') return NextResponse.json({ error: 'needs link' }, { status: 409 })
    return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  }
  const started = Date.now() // the budget covers the account and repo checks and the classifier too
  const account = await authorizeAccount(token)
  if ('refusal' in account) return account.refusal
  const { userId } = account
  const admin = serviceClient()
  if (!admin) return NextResponse.json({ error: 'not configured' }, { status: 503 })
  // A capture never uses a project's link or a repo the caller names.
  const repo = captureOnly ? REPO : await linkedRepo(admin, userId, projectId as string)
  if (repo === null) return NextResponse.json({ error: 'unavailable' }, { status: 503 })
  if (!repo) return NextResponse.json({ error: 'needs link' }, { status: 409 })
  const access = await authorizeRepo(repo, { needIssues: true })
  if ('refusal' in access) return access.refusal
  const { repoPrivate } = access

  // A plan excerpt goes only into a private repo's issue (#451).
  // A capture's evidence (#583) goes with it to Osborn's repo.
  const cleaned = items
    .map(cleanItem)
    .filter((it): it is FollowUpItem => it !== null)
    .map(({ body: planBody, ...bare }) => (repoPrivate || !planBody || bare.kind === 'osborn_report' ? { ...bare, ...(planBody ? { body: planBody } : {}) } : bare))
  const why = new Map<string, 'security' | 'public'>()
  const unjudged = new Set<string>() // the model gave no verdict: nothing posts, the next flush asks again
  // An osborn_report is never filed into a project's repo, private or not (mayFile).
  const eligible: FollowUpItem[] = []
  for (const item of cleaned) {
    if (mayFile(item, repoPrivate, repo)) eligible.push(item)
    else why.set(item.key, 'public')
  }
  if (!repoPrivate) {
    // An osborn_report (#583) is screened by mayFile alone: the wide screen would hold ordinary captures such as 'auth screen loops'.
    const screened = await securityScreen(eligible.filter((it) => it.kind !== 'osborn_report'))
    for (const key of screened.held) why.set(key, 'security')
    for (const key of screened.unjudged) unjudged.add(key)
    const securityKeys = [...why].filter(([, w]) => w === 'security').map(([k]) => k)
    if (securityKeys.length) console.warn('[follow-through] held', { count: securityKeys.length, keys: securityKeys })
  }

  const results: Result[] = []
  let sent = 0
  for (const item of cleaned) {
    if (unjudged.has(item.key)) {
      results.push({ key: item.key, action: 'error', why: 'unjudged' })
      continue
    }
    const held = why.get(item.key)
    if (held) {
      results.push({ key: item.key, action: 'held', why: held })
      continue
    }
    // Past the time budget, or over the daily cap mid-batch: this item stays open for a later flush.
    if (Date.now() - started > ROUTE_BUDGET_MS) {
      results.push({ key: item.key, action: 'error' })
      continue
    }
    // Daily cap per account, counted per issue actually created (a dedup skip costs nothing);
    // already over it → 429 before any write.
    if (accountLimiter.atLimit(userId)) {
      if (!sent) return NextResponse.json({ error: 'daily limit reached' }, { status: 429 })
      results.push({ key: item.key, action: 'error' })
      continue
    }
    sent++
    const r = await fileFollowUp(repo, item)
    if (r.ok && r.action === 'created') accountLimiter.limited(userId)
    results.push(r.ok ? { key: item.key, action: r.action, url: r.url } : { key: item.key, action: 'error' })
  }
  return NextResponse.json({ results, repo })
}
