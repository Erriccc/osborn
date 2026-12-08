import { NextResponse } from 'next/server'
import { RESEARCH_FILE_RE, RESEARCH_MAX_BYTES, openResearchPr } from '@/lib/github-issue-mirror'
import { looksSecurityRelated } from '@/lib/follow-through'
import { authorizeAccount, authorizeRepo } from '@/lib/follow-through-auth'
import { redactSecrets } from '@/lib/redactSecrets'
import { bearerToken } from '@/lib/sync-token-auth'

/**
 * POST /api/follow-through/research — open a `research` PR adding one finding file (#621). `{ repo, path, title, content }`,
 * same auth as /api/follow-through (sync token, admin account, a repo the server's token can push to). Only the Findings
 * file is sent (the Private text stays on the machine). A file that redacts to something else (a secret) is refused, and a
 * security-sounding finding is `held` for a public or unknown-visibility repo. Replies `{ action: 'created'|'updated'|'held', url? }`.
 */
export async function POST(request: Request) {
  const token = bearerToken(request)
  if (token.length < 16) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const raw = await request.text()
  if (raw.length > RESEARCH_MAX_BYTES * 2) return NextResponse.json({ error: 'body too large' }, { status: 413 })
  let body: { repo?: unknown; path?: unknown; title?: unknown; content?: unknown } = {}
  try { body = JSON.parse(raw) } catch {}
  const { repo, path, title, content } = body
  if (typeof repo !== 'string' || repo.length > 140 || typeof path !== 'string' || !RESEARCH_FILE_RE.test(path) ||
      typeof title !== 'string' || !title || title.length > 160 || typeof content !== 'string' || !content ||
      Buffer.byteLength(content) > RESEARCH_MAX_BYTES) {
    return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  }
  if (redactSecrets(content) !== content) return NextResponse.json({ error: 'secret in content' }, { status: 422 })
  const account = await authorizeAccount(token)
  if ('refusal' in account) return account.refusal
  const auth = await authorizeRepo(repo)
  if ('refusal' in auth) return auth.refusal
  if (!auth.repoPrivate && looksSecurityRelated(`${title}\n${content}`)) return NextResponse.json({ action: 'held' })
  const r = await openResearchPr(repo, path, content, title.replace(/\s+/g, ' ').trim())
  if (!r.ok) return NextResponse.json({ error: 'github unavailable' }, { status: 503 })
  return NextResponse.json({ action: r.updated ? 'updated' : 'created', url: r.url })
}
