import { NextResponse } from 'next/server'
import { serviceClient } from '@/lib/sandbox-claims'
import { githubConfigured, repoAccess } from '@/lib/github-issue-mirror'
import { validRepo } from '@/lib/follow-through'
import { isAdminEmail } from '@/lib/admin'
import { accountEmail } from '@/lib/phone-code'
import { syncTokenUserId } from '@/lib/sync-token-auth'

export type Refusal = { refusal: NextResponse }
const refuse = (error: string, status: number): Refusal => ({ refusal: NextResponse.json({ error }, { status }) })

/**
 * Who may use the follow-through and project-repo routes (#378, #653): the sync token names the machine's account,
 * and only an admin account (ADMIN_EMAILS) may file or link. Returns the account, or the refusal to send.
 */
export async function authorizeAccount(token: string): Promise<{ userId: string } | Refusal> {
  const admin = serviceClient()
  if (!admin) return refuse('not configured', 503)
  const userId = await syncTokenUserId(admin, token)
  if (!userId) return refuse('unauthorized', 401)
  if (!isAdminEmail(await accountEmail(admin, userId))) return refuse('not allowed', 403)
  return { userId }
}

/**
 * Whether `repo` may be written to: the server's GitHub token must push to it and, with `needIssues` (callers that
 * file issues; the research PR and founder routes do not), it must have issues on
 * (a repo it cannot read counts as no access and public). Returns its visibility, or the refusal to send.
 */
export async function authorizeRepo(repo: string, opts: { needIssues?: boolean } = {}): Promise<{ repoPrivate: boolean } | Refusal> {
  if (!validRepo(repo)) return refuse('repo not allowed', 403)
  if (!githubConfigured()) return refuse('not configured', 503)
  const access = await repoAccess(repo)
  if (!access.canPush || (opts.needIssues && !access.hasIssues)) return refuse('repo not allowed', 403)
  return { repoPrivate: access.isPrivate }
}
