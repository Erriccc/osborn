import { NextResponse } from 'next/server'
import { serviceClient } from '@/lib/sandbox-claims'
import { githubConfigured, repoAccess } from '@/lib/github-issue-mirror'
import { validRepo } from '@/lib/follow-through'
import { isAdminEmail } from '@/lib/admin'
import { accountEmail } from '@/lib/phone-code'
import { syncTokenUserId } from '@/lib/sync-token-auth'

const refuse = (error: string, status: number) => ({ refusal: NextResponse.json({ error }, { status }) })

/**
 * Who may use the follow-through routes for `repo` (#378): the sync token names the machine's account, only an
 * admin account may file, and only into a repo the server's GitHub token can push to (a repo it cannot read
 * counts as no access and public). Returns the account and the repo's visibility, or the refusal to send.
 */
export async function authorizeFollowThrough(token: string, repo: string): Promise<{ userId: string; repoPrivate: boolean } | { refusal: NextResponse }> {
  const admin = serviceClient()
  if (!admin) return refuse('not configured', 503)
  const userId = await syncTokenUserId(admin, token)
  if (!userId) return refuse('unauthorized', 401)
  if (!isAdminEmail(await accountEmail(admin, userId))) return refuse('not allowed', 403)
  if (!validRepo(repo)) return refuse('repo not allowed', 403)
  if (!githubConfigured()) return refuse('not configured', 503)
  const access = await repoAccess(repo)
  if (!access.canPush) return refuse('repo not allowed', 403)
  return { userId, repoPrivate: access.isPrivate }
}
