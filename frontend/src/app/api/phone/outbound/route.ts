import { NextResponse } from 'next/server'
import { serviceClient } from '@/lib/sandbox-claims'
import { bearerToken, syncTokenUserId } from '@/lib/sync-token-auth'
import { parseOutboundEvent } from '@/lib/phone-outbound'
import { planOutboundCall } from '@/lib/phone-outbound-calls'
import { getPublicOrigin } from '@/lib/public-origin'

/**
 * POST /api/phone/outbound — Osborn calls the user (#369). The agent asks with its sync token,
 * `{ event: 'done' | 'approval' }`. Replies at once: 202 `{ok:true}` when a call is being placed, or
 * 200 `{ok:false, reason}` when none is (no consent, no verified number, trunk not set up, asked
 * again within 10 minutes, daily cap). The dialling and the agent joining go on in the background.
 */
export async function POST(request: Request) {
  const token = bearerToken(request)
  if (token.length < 16) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const raw = await request.text()
  if (raw.length > 1024) return NextResponse.json({ error: 'body too large' }, { status: 413 })
  let body: unknown = null
  try { body = JSON.parse(raw) } catch {}
  const event = parseOutboundEvent(body)
  if (!event) return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  const admin = serviceClient()
  if (!admin) return NextResponse.json({ error: 'not configured' }, { status: 503 })
  const userId = await syncTokenUserId(admin, token)
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const plan = await planOutboundCall(userId, event, getPublicOrigin(request))
  if ('refused' in plan) return NextResponse.json({ ok: false, reason: plan.refused })
  void plan.run().catch((e) => console.error(`[phone-out] failed: ${(e as Error).message}`))
  return NextResponse.json({ ok: true }, { status: 202 })
}
