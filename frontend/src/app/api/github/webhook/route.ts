import { NextResponse } from 'next/server'
import { checkSandboxClaim, serviceClient } from '@/lib/sandbox-claims'
import { lookupSandbox } from '@/lib/connect-agent'
import { isAdminEmail } from '@/lib/admin'
import { accountEmail } from '@/lib/phone-code'
import { nudgeLimiter, pingRepo, verifyGithubSignature } from '@/lib/github-webhook'

/**
 * /api/github/webhook — GitHub App webhook (#993). A trigger only: a signed delivery for a watched event tells
 * each running admin machine "this repo changed" (POST /founder-nudge); the agent re-reads the founder queue
 * through /api/follow-through/founder itself, with its usual gates. Nothing is stored and no event text is
 * forwarded. A stopped machine is never woken (the 30 s pause check catches up on its next start), and a
 * machine whose live session is not on that repo drops the ping.
 */

type Row = { user_id: string; sandbox_id: string | null; sync_token: string | null }

async function nudge(repo: string): Promise<void> {
  const admin = serviceClient()
  if (!admin) return
  const { data } = await admin.from('instances').select('user_id, sandbox_id, sync_token').not('sandbox_id', 'is', null).not('sync_token', 'is', null).limit(500)
  await Promise.all(((data ?? []) as Row[]).map(async (row) => {
    try {
      if (!row.sandbox_id || !row.sync_token || !isAdminEmail(await accountEmail(admin, row.user_id))) return
      if ((await checkSandboxClaim(null, row.sandbox_id, row.user_id)) !== 'mine') return
      const sb = await lookupSandbox(row.user_id, row.sandbox_id)
      if (!sb?.previewUrl || sb.status !== 'running') return
      await fetch(`${sb.previewUrl}/founder-nudge`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${row.sync_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo }),
        signal: AbortSignal.timeout(5000),
        cache: 'no-store',
      })
    } catch (e) { console.warn(`[github-webhook] nudge failed: ${(e as Error).message}`) }
  }))
}

export async function POST(request: Request) {
  const body = await request.text()
  if (!verifyGithubSignature(body, request.headers.get('x-hub-signature-256'), process.env.GITHUB_WEBHOOK_SECRET)) {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 })
  }
  let payload: unknown
  try { payload = JSON.parse(body) } catch { return NextResponse.json({ error: 'invalid payload' }, { status: 400 }) }
  const repo = pingRepo(request.headers.get('x-github-event'), payload)
  // GitHub wants a fast 200: nudge in the background.
  if (repo && !nudgeLimiter.limited(repo.toLowerCase())) {
    void nudge(repo).catch((e) => console.error(`[github-webhook] ${(e as Error).message}`))
  }
  return NextResponse.json({ ok: true })
}
