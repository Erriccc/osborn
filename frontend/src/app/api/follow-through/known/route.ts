import { NextResponse } from 'next/server'
import { listKnownIssues } from '@/lib/github-issue-mirror'
import { authorizeFollowThrough } from '@/lib/follow-through-auth'
import { bearerToken } from '@/lib/sync-token-auth'

/**
 * POST /api/follow-through/known — the repo's recent issues, open and closed, for the agent's issue filer (#457)
 * to merge duplicates against. `{ repo }`, same auth as /api/follow-through. Replies
 * `{ issues: [{ number, title, state, notPlanned?, url }] }`, or 503 when GitHub cannot be read.
 */
export async function POST(request: Request) {
  const token = bearerToken(request)
  if (token.length < 16) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const raw = await request.text()
  if (raw.length > 1024) return NextResponse.json({ error: 'body too large' }, { status: 413 })
  let body: { repo?: unknown } = {}
  try { body = JSON.parse(raw) } catch {}
  const repo = body.repo
  if (typeof repo !== 'string' || repo.length > 140) return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  const auth = await authorizeFollowThrough(token, repo)
  if ('refusal' in auth) return auth.refusal
  const issues = await listKnownIssues(repo)
  if (!issues) return NextResponse.json({ error: 'github unavailable' }, { status: 503 })
  return NextResponse.json({ issues })
}
