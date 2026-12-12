import { NextResponse } from 'next/server'
import { createPrivateRepo, githubConfigured, listPushableRepos } from '@/lib/github-issue-mirror'
import { validRepo } from '@/lib/follow-through'
import { authorizeAccount, authorizeRepo } from '@/lib/follow-through-auth'
import { bearerToken } from '@/lib/sync-token-auth'
import { serviceClient } from '@/lib/sandbox-claims'
import { insertLink, linkedRepo, replaceLink, rankCandidates, validProjectId, validRepoName } from '@/lib/project-repo'
import { createRateLimiter } from '@/lib/demo-rate-limit'

/**
 * POST /api/project-repo — a project's GitHub repo link for follow-through filing (#653).
 *
 * Called by the agent with `Authorization: Bearer <sync token>` (same account rule as /api/follow-through: admin
 * accounts only). JSON `{ action, projectId, ... }`:
 * - `status` → `{ linked, repo? }`.
 * - `suggest` `{ name?, originRepo? }` → `{ linked, repo?, candidates: [{ repo, private, reason }] }`: the link when
 *   there is one, else up to 5 repos the server's token can push to (`rankCandidates`). Never writes.
 * - `confirm` `{ repo, confirmed: true }` → `{ linked: true, repo }`: only after the user's explicit yes; the repo must
 *   take pushes and issues; a project linked to another repo is relinked (`relinked: true`); a lost race is 409 `already linked`.
 * - `create` `{ name, confirmed: true }` → `{ linked: true, repo, created: true }`: a new PRIVATE repo under the
 *   server token's account (visibility is fixed, no field changes it), then linked; refused when already linked.
 * Errors: 400 invalid request / confirmation required, 401, 403, 409, 502 `github failed`, 503. No reply carries a
 * GitHub body or token.
 */
const MAX_BODY = 4 * 1024
// `create` makes a real repo in the server token's account, and the route can only take the caller's word that a
// user said yes (GHSA-85vp-hppp-hx4q). A cap is not consent, but it bounds what a loop or a hostile caller can
// make before anyone notices: a person linking projects by hand does not need more than this in a day.
const CREATE_PER_DAY = 5
const createLimiter = createRateLimiter({ limit: CREATE_PER_DAY, windowMs: 24 * 60 * 60_000, maxKeys: 10_000 })
const json = (body: unknown, status = 200) => NextResponse.json(body, { status })

export async function POST(request: Request) {
  const token = bearerToken(request)
  if (token.length < 16) return json({ error: 'unauthorized' }, 401)
  const raw = await request.text()
  if (raw.length > MAX_BODY) return json({ error: 'body too large' }, 413)
  let body: Record<string, unknown> = {}
  try { body = JSON.parse(raw) ?? {} } catch {}
  if (!body || typeof body !== 'object') body = {}
  const { action, projectId } = body
  if (!validProjectId(projectId) || !['status', 'suggest', 'confirm', 'create'].includes(action as string)) {
    return json({ error: 'invalid request' }, 400)
  }
  if ((action === 'confirm' || action === 'create') && body.confirmed !== true) return json({ error: 'confirmation required' }, 400)
  if (action === 'confirm' && (typeof body.repo !== 'string' || !validRepo(body.repo))) return json({ error: 'invalid request' }, 400)
  if (action === 'create' && !validRepoName(body.name)) return json({ error: 'invalid request' }, 400)

  const account = await authorizeAccount(token)
  if ('refusal' in account) return account.refusal
  const { userId } = account
  const admin = serviceClient()
  if (!admin) return json({ error: 'not configured' }, 503)
  const current = await linkedRepo(admin, userId, projectId)
  if (current === null) return json({ error: 'unavailable' }, 503)

  if (action === 'status') return json(current ? { linked: true, repo: current } : { linked: false })

  if (action === 'suggest') {
    if (current) return json({ linked: true, repo: current, candidates: [] })
    if (!githubConfigured()) return json({ error: 'not configured' }, 503)
    const repos = await listPushableRepos()
    if (!repos) return json({ error: 'github failed' }, 502)
    const name = typeof body.name === 'string' ? body.name.slice(0, 100) : undefined
    const originRepo = typeof body.originRepo === 'string' ? body.originRepo.slice(0, 201) : undefined
    return json({ linked: false, candidates: rankCandidates(repos, name, originRepo) })
  }

  if (action === 'confirm') {
    const repo = body.repo as string
    if (current && current.toLowerCase() === repo.toLowerCase()) return json({ linked: true, repo: current })
    const access = await authorizeRepo(repo, { needIssues: true })
    if ('refusal' in access) return access.refusal
    if (current) return (await replaceLink(admin, userId, projectId, repo)) ? json({ linked: true, repo, relinked: true }) : json({ error: 'unavailable' }, 503)
    const r = await insertLink(admin, userId, projectId, repo)
    if (r === 'conflict') return json({ error: 'already linked' }, 409)
    if (r === 'failed') return json({ error: 'unavailable' }, 503)
    return json({ linked: true, repo })
  }

  // create
  if (current) return json({ error: 'already linked' }, 409)
  if (!githubConfigured()) return json({ error: 'not configured' }, 503)
  // Counted before the call, so a burst cannot race past it. A refused attempt still counts: `release` clears the
  // key outright rather than decrementing it, which at a cap above 1 would hand back the whole day on one failure.
  if (createLimiter.limited(userId)) return json({ error: 'too many repos created today' }, 429)
  const made = await createPrivateRepo(body.name as string)
  if (!made.ok) return made.error === 'exists' ? json({ error: 'name taken' }, 409) : json({ error: 'github failed' }, 502)
  const r = await insertLink(admin, userId, projectId, made.repo)
  if (r === 'conflict') return json({ error: 'already linked' }, 409)
  if (r === 'failed') return json({ error: 'unavailable' }, 503)
  return json({ linked: true, repo: made.repo, created: true })
}
