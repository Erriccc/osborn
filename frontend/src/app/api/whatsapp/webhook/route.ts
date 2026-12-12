import { NextResponse } from 'next/server'
import { machineForPhone, serviceClient } from '@/lib/sandbox-claims'
import { wakeUserAgent } from '@/lib/connect-agent'
import { touchLastSeen } from '@/lib/last-seen'
import { toUsE164 } from '@/lib/phone'
import { createRateLimiter } from '@/lib/demo-rate-limit'
import { askAgentForReply, sendWhatsAppText, textMessages, verifyChallenge, verifyMetaSignature } from '@/lib/whatsapp-inbound'

/**
 * /api/whatsapp/webhook — Meta WhatsApp Cloud API webhook (#679, messages in).
 *
 * GET answers Meta's verify handshake (META_WA_WEBHOOK_VERIFY_TOKEN). POST is
 * signed with the app secret (META_WA_APP_SECRET). A text from a number verified
 * on an account (auth.users.phone, the same lookup as phone calls) wakes that
 * account's machine through wakeUserAgent, the path the browser and phone calls
 * use. Any other number is ignored: no reply, nothing woken.
 *
 * The agent answers each text with one read-only turn (POST /text-turn) and the
 * reply goes back in the same chat, inside Meta's 24-hour window the text opened.
 * Caller ID is not proof of who types, so that turn cannot edit or run anything.
 * Messages the agent starts (outside the window, as the approved template) go through /api/whatsapp/send.
 * Not built yet: links for long results.
 */

export async function GET(request: Request) {
  const challenge = verifyChallenge(new URL(request.url).searchParams, process.env.META_WA_WEBHOOK_VERIFY_TOKEN)
  return challenge === null ? new NextResponse('forbidden', { status: 403 }) : new NextResponse(challenge)
}

// One wake per number at a time: a burst of texts or a Meta retry joins the one in flight.
const waking = new Set<string>()
// Message ids already handled (Meta redelivers until it gets a fast 200): a limit of one per id, oldest dropped past 1000.
const seenIds = createRateLimiter({ limit: 1, windowMs: Infinity, maxKeys: 1000 })

type Inbound = { phoneNumberId: string; from: string; text: string }

async function wakeFor(e164: string, texts: Inbound[]): Promise<void> {
  if (waking.has(e164)) return
  waking.add(e164)
  try { await wakeOnce(e164, texts) } finally { waking.delete(e164) }
}

async function wakeOnce(e164: string, texts: Inbound[]): Promise<void> {
  const admin = serviceClient()
  if (!admin) return
  const owner = await machineForPhone(admin, e164)
  if (!owner) return
  const { userId, sandboxId, syncToken } = owner
  const r = await wakeUserAgent(userId, sandboxId, async () => syncToken, undefined, false)
  if (!r.ok) { console.warn(`[whatsapp] could not wake the machine: ${r.reason}`); return }
  touchLastSeen(admin, userId)
  const token = process.env.META_WA_TOKEN
  if (!token) return
  for (const m of texts) {
    const reply = await askAgentForReply(r.agentUrl, syncToken, m.text)
    if (!reply) continue
    if (!(await sendWhatsAppText(m.phoneNumberId, token, m.from, reply))) console.warn('[whatsapp] reply was refused by Meta')
  }
}

export async function POST(request: Request) {
  const body = await request.text()
  if (!verifyMetaSignature(body, request.headers.get('x-hub-signature-256'), process.env.META_WA_APP_SECRET)) {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 })
  }
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch { return NextResponse.json({ error: 'invalid payload' }, { status: 400 }) }
  // Meta retries anything but a fast 200, so wake in the background.
  // Verified numbers are US-only (toUsE164, as phone calls and Settings).
  // Meta's `from` carries the country code: only 1 + 10 digits is a US number (a bare 10-digit foreign number must not read as one).
  // A delivery for another number of the same Meta app, or a message id already handled (a retry), is skipped.
  const ownNumber = process.env.META_WA_PHONE_ID
  const bySender = new Map<string, Inbound[]>()
  for (const m of textMessages(parsed)) {
    if (ownNumber && m.phoneNumberId !== ownNumber) continue
    if (!/^1\d{10}$/.test(m.from) || seenIds.limited(m.id)) continue
    const e164 = toUsE164(m.from)
    if (e164) bySender.set(e164, [...(bySender.get(e164) ?? []), { phoneNumberId: m.phoneNumberId, from: m.from, text: m.text }])
  }
  for (const [from, texts] of Array.from(bySender.entries())) {
    void wakeFor(from, texts).catch((e) => console.error(`[whatsapp] wake failed: ${(e as Error).message}`))
  }
  return NextResponse.json({ ok: true })
}
