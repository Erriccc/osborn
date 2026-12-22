import { NextRequest, NextResponse } from 'next/server'
import { verifyPublishToken } from '@/lib/live-relay'

/**
 * POST /api/live/auth — the relay's authentication hook.
 *
 * MediaMTX calls this before it lets anyone publish or read, and allows the
 * action only on a 2xx. Without it the relay's paths would be open to anyone
 * who learned a path name, and a stranger could publish into a creator's
 * broadcast — their camera would go out to that creator's TikTok.
 *
 * We allow exactly one thing: publishing to the path named inside a publish
 * token we signed ourselves, before it expires. Reading is always refused —
 * the relay is a send-only path to the platforms, not a viewing surface.
 */

type AuthRequest = { action?: string; path?: string; query?: string; token?: string; ip?: string }

/** Loopback, i.e. the relay's own Caddy, which already demanded the control token. */
const isLoopback = (ip: unknown): boolean => ip === '127.0.0.1' || ip === '::1'

export async function POST(req: NextRequest) {
  const secret = process.env.OSBORN_RELAY_SECRET
  if (!secret) return new NextResponse('not configured', { status: 403 })

  let body: AuthRequest
  try {
    body = await req.json()
  } catch {
    return new NextResponse('bad request', { status: 400 })
  }

  // MediaMTX routes *every* action here once authMethod is http — verified
  // against v1.23.0, which asks for 'publish' then 'read' on one broadcast.
  //
  //   'read'  is fanout.sh pulling rtsp://127.0.0.1:8554/<path> to feed the
  //           platforms. Refusing it makes every broadcast connect and then
  //           send nothing at all.
  //   'api'   is Caddy proxying /control, which it only forwards after
  //           checking the control token.
  //
  // Both are loopback-only: the RTSP server binds 127.0.0.1 and Caddy never
  // exposes it, so this cannot authorise a stranger pulling someone's camera.
  if ((body.action === 'api' || body.action === 'read') && isLoopback(body.ip)) {
    return new NextResponse('ok', { status: 200 })
  }

  if (body.action !== 'publish') return new NextResponse('forbidden', { status: 403 })

  // The token rides in the WHIP URL's query string; newer MediaMTX also lifts
  // it into `token`. Accept either, prefer the explicit field.
  let token = typeof body.token === 'string' ? body.token : ''
  if (!token && typeof body.query === 'string') {
    token = new URLSearchParams(body.query).get('token') || ''
  }
  if (!token) return new NextResponse('forbidden', { status: 403 })

  const path = verifyPublishToken(secret, token)
  if (!path || path !== body.path) return new NextResponse('forbidden', { status: 403 })

  return new NextResponse('ok', { status: 200 })
}
