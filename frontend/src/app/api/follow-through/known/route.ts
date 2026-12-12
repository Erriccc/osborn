import { NextResponse } from 'next/server'
import { listKnownIssues } from '@/lib/github-issue-mirror'
import { authorizeAccount, authorizeRepo } from '@/lib/follow-through-auth'
import { bearerToken } from '@/lib/sync-token-auth'
import { serviceClient } from '@/lib/sandbox-claims'
import { linkedRepo, validProjectId } from '@/lib/project-repo'

/**
 * POST /api/follow-through/known — the linked repo's recent issues, open and closed, for the agent's issue filer (#457)
 * to merge duplicates against. `{ projectId }`, same auth and link lookup as /api/follow-through (409 `needs link`
 * when the project has none; a repo in the body is never read). Replies
 * `{ issues: [{ number, title, state, notPlanned?, url }] }`, or 503 when GitHub cannot be read.
 */
export async function POST(request: Request) {
  const token = bearerToken(request)
  if (token.length < 16) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const raw = await request.text()
  if (raw.length > 1024) return NextResponse.json({ error: 'body too large' }, { status: 413 })
  let body: { projectId?: unknown } = {}
  try { body = JSON.parse(raw) } catch {}
  const { projectId } = body
  if (!validProjectId(projectId)) return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  const account = await authorizeAccount(token)
  if ('refusal' in account) return account.refusal
  const admin = serviceClient()
  if (!admin) return NextResponse.json({ error: 'not configured' }, { status: 503 })
  const repo = await linkedRepo(admin, account.userId, projectId)
  if (repo === null) return NextResponse.json({ error: 'unavailable' }, { status: 503 })
  if (!repo) return NextResponse.json({ error: 'needs link' }, { status: 409 })
  const access = await authorizeRepo(repo, { needIssues: true })
  if ('refusal' in access) return access.refusal
  const issues = await listKnownIssues(repo)
  if (!issues) return NextResponse.json({ error: 'github unavailable' }, { status: 503 })
  return NextResponse.json({ issues })
}
