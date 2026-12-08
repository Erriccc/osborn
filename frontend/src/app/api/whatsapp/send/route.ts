import { NextResponse } from 'next/server'
import { machineForPhone, serviceClient } from '@/lib/sandbox-claims'
import { bearerToken, syncTokenUserId } from '@/lib/sync-token-auth'
import { toUsE164 } from '@/lib/phone'
import { createRateLimiter } from '@/lib/demo-rate-limit'
import { cleanNotice, sendNotice } from '@/lib/whatsapp-outbound'

/**
 * POST /api/whatsapp/send — Osborn texts the user on WhatsApp (#679). The agent asks with its sync
 * token, `{ text }`. The text goes only to the account's own verified US number (there is no
 * recipient field), as free-form text inside Meta's 24-hour window and as the approved template
 * (META_WA_NOTIFY_TEMPLATE) outside it. Answers 200 `{ ok, via }` or 200 `{ ok:false, reason }`:
 * `not-configured`, `no-number`, `no-consent`, `rate-limited`, `window` (closed, no template), `refused`, `error`.
 */
const perHour = createRateLimiter({ limit: 20, windowMs: 3_600_000, maxKeys: 2000 })

export async function POST(request: Request) {
  const token = bearerToken(request)
  if (token.length < 16) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const raw = await request.text()
  if (raw.length > 4096) return NextResponse.json({ error: 'body too large' }, { status: 413 })
  let body: { text?: unknown } = {}
  try { body = JSON.parse(raw) } catch {}
  const text = cleanNotice(body?.text)
  if (!text) return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  const admin = serviceClient()
  if (!admin) return NextResponse.json({ error: 'not configured' }, { status: 503 })
  const userId = await syncTokenUserId(admin, token)
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const refuse = (reason: string) => NextResponse.json({ ok: false, reason })
  const phoneNumberId = process.env.META_WA_PHONE_ID
  const metaToken = process.env.META_WA_TOKEN
  if (!phoneNumberId || !metaToken) return refuse('not-configured')
  const { data: account } = await admin.auth.admin.getUserById(userId)
  const to = account?.user?.phone_confirmed_at ? toUsE164(account.user.phone) : null
  // The number must resolve back to this account's own machine, as an inbound text or call does.
  const owner = to ? await machineForPhone(admin, to) : null
  if (!to || !owner || owner.userId !== userId) return refuse('no-number')
  // The same consent box as calls (instances.call_consent_at): no agreement, no first-contact text.
  const { data: inst } = await admin.from('instances').select('call_consent_at').eq('user_id', userId).single()
  if (!inst?.call_consent_at) return refuse('no-consent')
  if (perHour.limited(userId)) return refuse('rate-limited')
  const r = await sendNotice(
    { phoneNumberId, token: metaToken, template: process.env.META_WA_NOTIFY_TEMPLATE || undefined, language: process.env.META_WA_TEMPLATE_LANG || 'en_US' },
    to.replace(/\D/g, ''), text,
  )
  if (!r.ok) console.warn(`[whatsapp] notice not sent: ${r.reason}`)
  return NextResponse.json(r)
}
