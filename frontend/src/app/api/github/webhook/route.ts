import { NextResponse } from 'next/server'
import { checkSandboxClaim, serviceClient } from '@/lib/sandbox-claims'
import { lookupSandbox } from '@/lib/connect-agent'
import { isAdminEmail } from '@/lib/admin'
import { accountEmail } from '@/lib/phone-code'
import { nudgeLimiter, pingRepo } from '@/lib/github-webhook'
import { verifyHubSignature } from '@/lib/standard-webhook'
import { agentFetch, type InstanceRow } from '@/lib/agent-fetch'

/**
 * /api/github/webhook — GitHub App webhook (#993). A trigger only: a signed delivery for a watched event tells
 * each running admin machine "this repo changed" (POST /founder-nudge); the agent re-reads the founder queue
 * through /api/follow-through/founder itself, with its usual gates. Nothing is stored and no event text is
 * forwarded. A stopped machine is never woken (the 30 s pause check catches up on its next start), and a
 * machine whose live session is not on that repo drops the ping.
 */

/** Machines that accepted the ping; logged, since the 200 goes out first. */
async function nudge(repo: string): Promise<number> {
  const admin = serviceClient()
  if (!admin) return 0
  let nudged = 0
  const { data } = await admin.from('instances').select('user_id, sandbox_id, sync_token').not('sandbox_id', 'is', null).not('sync_token', 'is', null).limit(500)
  await Promise.all(((data ?? []) as InstanceRow[]).map(async (row) => {
    try {
      if (!row.sandbox_id || !row.sync_token || !isAdminEmail(await accountEmail(admin, row.user_id))) return
      if ((await checkSandboxClaim(null, row.sandbox_id, row.user_id)) !== 'mine') return
      const sb = await lookupSandbox(row.user_id, row.sandbox_id)
      if (!sb?.previewUrl || sb.status !== 'running') return
      const res = await agentFetch(sb.previewUrl, row.sync_token, { path: '/founder-nudge', method: 'POST', body: JSON.stringify({ repo }) }, 5000)
      if (res.body?.nudged === true) nudged++
    } catch (e) { console.warn(`[github-webhook] nudge failed: ${(e as Error).message}`) }
  }))
  return nudged
}

/** A browser visit is the likeliest manual check: say what this URL is instead of a blank 405. */
export function GET() {
  return new NextResponse('GitHub App webhook for Osborn. It accepts only signed POST deliveries from GitHub; see the app\'s Advanced tab on GitHub for recent deliveries.\n', {
    status: 405,
    headers: { Allow: 'POST', 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

export async function POST(request: Request) {
  const body = await request.text()
  if (!verifyHubSignature(body, request.headers.get('x-hub-signature-256'), process.env.GITHUB_WEBHOOK_SECRET)) {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 })
  }
  let payload: unknown
  try { payload = JSON.parse(body) } catch { return NextResponse.json({ error: 'invalid payload' }, { status: 400 }) }
  const repo = pingRepo(request.headers.get('x-github-event'), payload)
  // GitHub wants a fast 200: nudge in the background. `outcome` names what happened (metadata only), so GitHub's
  // delivery view tells "ignored" and "rate_limited" from a real nudge.
  if (!repo) return NextResponse.json({ ok: true, outcome: 'ignored' })
  if (nudgeLimiter.limited(repo.toLowerCase())) return NextResponse.json({ ok: true, outcome: 'rate_limited' })
  void nudge(repo)
    .then((n) => console.log(`[github-webhook] ${repo}: ${n} machine(s) nudged`))
    .catch((e) => console.error(`[github-webhook] ${(e as Error).message}`))
  return NextResponse.json({ ok: true, outcome: 'nudging' })
}
