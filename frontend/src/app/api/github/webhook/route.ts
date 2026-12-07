import { NextResponse } from 'next/server'
import { verifyMetaSignature } from '@/lib/whatsapp-inbound'
import { decideDispatch, dispatchToCentral } from '@/lib/github-agent-dispatch'
import { createRateLimiter } from '@/lib/demo-rate-limit'

/**
 * /api/github/webhook — the osborn-voice-native App's webhook (#948). GitHub signs the
 * raw body with the webhook secret as `X-Hub-Signature-256: sha256=<hex>`, the same
 * format Meta uses, so the same check runs. An owner-opened issue or owner `/agent`
 * comment in an installed repo becomes a repository_dispatch on the central repo
 * (see docs/central-agent-workflow.md). Env: GITHUB_APP_WEBHOOK_SECRET, GITHUB_APP_ID,
 * GITHUB_APP_PRIVATE_KEY, optional OSBORN_AGENT_OWNERS (comma list, default Erriccc).
 */
// One dispatch per delivery id (a manual redelivery repeats the id).
const seen = createRateLimiter({ limit: 1, windowMs: Infinity, maxKeys: 1000 })

export async function POST(request: Request) {
  const body = await request.text()
  if (!verifyMetaSignature(body, request.headers.get('x-hub-signature-256'), process.env.GITHUB_APP_WEBHOOK_SECRET)) {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 })
  }
  let payload: Record<string, unknown>
  try { payload = JSON.parse(body) } catch { return NextResponse.json({ error: 'invalid payload' }, { status: 400 }) }
  const event = request.headers.get('x-github-event') ?? ''
  if (event === 'ping') return NextResponse.json({ ok: true })
  const owners = (process.env.OSBORN_AGENT_OWNERS || 'Erriccc').split(',').map((s) => s.trim()).filter(Boolean)
  const decision = decideDispatch(event, payload, owners)
  if (!decision.run) return NextResponse.json({ ok: true, skipped: decision.reason })
  // Recorded before the dispatch (no await between check and record), released if it fails.
  const delivery = request.headers.get('x-github-delivery')
  if (delivery && seen.limited(delivery)) return NextResponse.json({ ok: true, skipped: 'duplicate delivery' })
  const appId = process.env.GITHUB_APP_ID
  const key = process.env.GITHUB_APP_PRIVATE_KEY?.replace(/\\n/g, '\n')
  if (!appId || !key) return NextResponse.json({ error: 'app not configured' }, { status: 503 })
  const r = await dispatchToCentral(decision, appId, key).catch((e) => ({ ok: false, status: 0, error: String(e?.name || e) }))
  if (!r.ok) {
    console.warn(`[github-webhook] dispatch failed: HTTP ${r.status}`)
    if (delivery) seen.release(delivery)
  }
  return NextResponse.json({ ok: r.ok }, { status: r.ok ? 200 : 502 })
}
