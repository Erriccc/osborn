import { NextResponse } from 'next/server'
import { resolveDstApp } from '@/lib/org-migration'
import { requireAdmin, AdminAuthError } from '@/lib/admin'
import {
  DEFAULT_OPTS,
  enumerateFleet,
  liveDeps,
  parityReport,
  pullFinish,
  pullStart,
  replicateApp,
} from '@/lib/org-migration-fleet'

/**
 * POST /api/admin/migrate/fleet — one step of the Fly cross-org fleet move (#862, #507).
 *
 * Admin-only (server-side, same allowlist as /api/admin/users). Body:
 * `{ action, srcToken, dstToken, ... }`; the two Fly org tokens live only in the body, are
 * never logged and never echoed.
 *   fleet     { srcOrg }                    list source sprite and pool apps
 *   replicate { app, dstApp?, imageVer? }   app, IPs, volume, machine on the new image
 *   pull      { app, dstApp }               start the machine-to-machine data pull (returns `running`)
 *   pullStatus { app, dstApp }              running | failed | ok (then the Claude login copy and parity)
 *   parity    { pairs: [{src, dst}] }       which dest apps exist
 * One app per call, so the admin page can confirm each step.
 */
export async function POST(req: Request) {
  try {
    await requireAdmin()
  } catch (err) {
    const status = err instanceof AdminAuthError ? err.status : 403
    const message = err instanceof Error ? err.message : 'Admin access required'
    return NextResponse.json({ error: message }, { status })
  }

  // A cross-site form post (text/plain) cannot set this header without a preflight.
  if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    return NextResponse.json({ error: 'JSON body required' }, { status: 415 })
  }
  let body: Record<string, any>
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const srcToken = typeof body.srcToken === 'string' ? body.srcToken.trim() : ''
  const dstToken = typeof body.dstToken === 'string' ? body.dstToken.trim() : ''
  if (!srcToken || !dstToken) return NextResponse.json({ error: 'srcToken and dstToken required' }, { status: 400 })
  const tokens = { src: srcToken, dst: dstToken }
  const deps = liveDeps()

  try {
    switch (body.action) {
      case 'fleet': {
        if (typeof body.srcOrg !== 'string' || !/^[a-z0-9-]+$/i.test(body.srcOrg)) {
          return NextResponse.json({ error: 'srcOrg required' }, { status: 400 })
        }
        return NextResponse.json({ apps: await enumerateFleet(deps, body.srcOrg, srcToken) })
      }
      case 'replicate': {
        const imageVer = typeof body.imageVer === 'string' && /^[\w.-]+$/.test(body.imageVer) ? body.imageVer : DEFAULT_OPTS.imageVer
        const dstApp = typeof body.dstApp === 'string' ? body.dstApp : undefined
        const expected = resolveDstApp(String(body.app), {}, DEFAULT_OPTS.suffix)
        if (dstApp && expected && dstApp !== expected) return NextResponse.json({ error: 'dstApp does not match app' }, { status: 400 })
        return NextResponse.json(await replicateApp(deps, tokens, String(body.app), { ...DEFAULT_OPTS, imageVer }, dstApp))
      }
      case 'pull':
      case 'pullStatus': {
        // A sprite's destination is its own name's mapping, so a typo cannot land one user's login on another's machine.
        const app = String(body.app)
        const expected = resolveDstApp(app, {}, DEFAULT_OPTS.suffix)
        if (expected && body.dstApp !== expected) return NextResponse.json({ error: 'dstApp does not match app' }, { status: 400 })
        const step = body.action === 'pull' ? pullStart : pullFinish
        return NextResponse.json(await step(deps, tokens, app, String(body.dstApp)))
      }
      case 'parity': {
        const pairs = Array.isArray(body.pairs) ? body.pairs.slice(0, 50) : []
        return NextResponse.json({ pairs: await parityReport(deps, tokens, pairs) })
      }
      default:
        return NextResponse.json({ error: 'unknown action' }, { status: 400 })
    }
  } catch (err) {
    // The message names an app or a step, never a token (none is ever interpolated into one).
    const message = err instanceof Error ? err.message : 'failed'
    return NextResponse.json({ error: message }, { status: /^bad (dest )?app name/.test(message) ? 400 : 500 })
  }
}
