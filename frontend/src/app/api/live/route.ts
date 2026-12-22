import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServer } from '@/lib/supabase-server'
import { agentFetch } from '@/lib/agent-fetch'
import {
  PUBLISH_TTL_SECONDS, fanoutCommand, isSafeRtmpUrl, joinIngest, relayPath, signPublishToken,
} from '@/lib/live-relay'

/**
 * POST/DELETE /api/live — start or stop a creator's multistream broadcast.
 *
 * POST  {destinations: [{server, key}, ...]} -> {whipUrl, expiresAt}
 * DELETE                                     -> tears the relay path down
 *
 * Stream keys are never persisted. They live in the relay's in-memory path
 * config for the length of the broadcast and go away when the path is deleted,
 * which matches how the platforms work anyway — TikTok issues a fresh key per
 * broadcast. The browser sends them once and never gets them back.
 *
 * Only this route talks to the relay. Its control API is reachable solely with
 * OSBORN_RELAY_CONTROL_TOKEN, which never reaches the browser.
 */

const FANOUT = '/usr/local/bin/fanout.sh'

type Dest = { server?: unknown; key?: unknown }

function relayConfig() {
  const base = process.env.OSBORN_RELAY_URL
  const control = process.env.OSBORN_RELAY_CONTROL_TOKEN
  const secret = process.env.OSBORN_RELAY_SECRET
  if (!base || !control || !secret) return null
  return { base: base.replace(/\/+$/, ''), control, secret }
}

/** agentFetch already is Bearer + JSON + no-store, and carries the hard timeout
 *  this needs: an unreachable relay must not hang the request. */
const relayFetch = (cfg: { base: string; control: string }, path: string, init: RequestInit = {}) =>
  agentFetch(cfg.base, cfg.control, { ...init, path: `/control/v3${path}` })

export async function POST(req: NextRequest) {
  const cfg = relayConfig()
  if (!cfg) return NextResponse.json({ error: 'Live streaming is not configured on this deployment.' }, { status: 503 })

  const supabase = await createSupabaseServer()
  const { data: u } = await supabase.auth.getUser()
  if (!u.user) return NextResponse.json({ error: 'sign in' }, { status: 401 })

  let body: { destinations?: Dest[] }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 })
  }

  const raw = Array.isArray(body.destinations) ? body.destinations : []
  if (raw.length === 0) return NextResponse.json({ error: 'Add at least one destination.' }, { status: 400 })
  if (raw.length > 4) return NextResponse.json({ error: 'At most 4 destinations.' }, { status: 400 })

  // Validate before anything reaches a shell. See isSafeRtmpUrl.
  const destinations: string[] = []
  for (const d of raw) {
    if (typeof d?.server !== 'string' || typeof d?.key !== 'string') {
      return NextResponse.json({ error: 'Each destination needs a server URL and a stream key.' }, { status: 400 })
    }
    const url = joinIngest(d.server, d.key)
    if (!isSafeRtmpUrl(url)) {
      return NextResponse.json(
        { error: 'That server URL or stream key has characters we cannot accept. It should look like rtmp://host/app plus the key.' },
        { status: 400 },
      )
    }
    destinations.push(url)
  }

  const path = relayPath(u.user.id)
  const expiresAt = Math.floor(Date.now() / 1000) + PUBLISH_TTL_SECONDS

  // replace upserts, so this also clears any earlier path for this user: a
  // second Go Live must not leave the previous broadcast's destinations on.
  const res = await relayFetch(cfg, `/config/paths/replace/${path}`, {
    method: 'POST',
    body: JSON.stringify({ runOnAvailable: fanoutCommand(FANOUT, destinations), runOnAvailableRestart: true }),
  })

  if (!res.ok) {
    return NextResponse.json({ error: 'The relay did not accept the broadcast. Try again in a moment.' }, { status: 502 })
  }

  return NextResponse.json({
    whipUrl: `${cfg.base}/${path}/whip?token=${signPublishToken(cfg.secret, path, expiresAt)}`,
    expiresAt,
  })
}

/**
 * GET — is the fan-out actually pulling? A WHIP 2xx only proves the browser
 * reached the relay; it says nothing about whether ffmpeg started or the
 * platforms accepted the keys. A reader on the path means the fan-out
 * attached, which is the closest honest signal we can give the creator.
 */
export async function GET() {
  const cfg = relayConfig()
  if (!cfg) return NextResponse.json({ error: 'not configured' }, { status: 503 })

  const supabase = await createSupabaseServer()
  const { data: u } = await supabase.auth.getUser()
  if (!u.user) return NextResponse.json({ error: 'sign in' }, { status: 401 })

  const res = await relayFetch(cfg, `/paths/get/${relayPath(u.user.id)}`)
  const body = res.body as { ready?: boolean; readers?: unknown[] } | null
  return NextResponse.json({
    ready: Boolean(body?.ready),
    fanningOut: Array.isArray(body?.readers) && body.readers.length > 0,
  })
}

export async function DELETE() {
  const cfg = relayConfig()
  if (!cfg) return NextResponse.json({ ok: true })

  const supabase = await createSupabaseServer()
  const { data: u } = await supabase.auth.getUser()
  if (!u.user) return NextResponse.json({ error: 'sign in' }, { status: 401 })

  await relayFetch(cfg, `/config/paths/delete/${relayPath(u.user.id)}`, { method: 'DELETE' })
  return NextResponse.json({ ok: true })
}
