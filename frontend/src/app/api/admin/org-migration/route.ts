import { NextResponse } from 'next/server'
import { requireAdmin, AdminAuthError } from '@/lib/admin'
import {
  DEFAULT_OPTS,
  enumerateFleet,
  isAppName,
  liveDeps,
  parityReport,
  pullData,
  replicateApp,
} from '@/lib/org-migration-fleet'

/**
 * POST /api/admin/org-migration — one step of the Fly cross-org fleet move (#862, #507).
 *
 * Admin-only (server-side, same allowlist as /api/admin/users). Body:
 * `{ action, srcToken, dstToken, ... }`; the two Fly org tokens live only in the body, are
 * never logged and never echoed.
 *   fleet     { srcOrg }                    list source sprite and pool apps
 *   replicate { app, dstApp?, imageVer? }   app, IPs, volume, machine on the new image
 *   pull      { app, dstApp }               machine-to-machine data pull + Claude login copy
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
        if (!isAppName(body.app)) return NextResponse.json({ error: 'app required' }, { status: 400 })
        if (body.dstApp !== undefined && !isAppName(body.dstApp)) return NextResponse.json({ error: 'bad dstApp' }, { status: 400 })
        const imageVer = typeof body.imageVer === 'string' && /^[\w.-]+$/.test(body.imageVer) ? body.imageVer : DEFAULT_OPTS.imageVer
        return NextResponse.json(await replicateApp(deps, tokens, body.app, { ...DEFAULT_OPTS, imageVer }, body.dstApp))
      }
      case 'pull': {
        if (!isAppName(body.app) || !isAppName(body.dstApp)) {
          return NextResponse.json({ error: 'app and dstApp required' }, { status: 400 })
        }
        return NextResponse.json(await pullData(deps, tokens, body.app, body.dstApp))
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
    return NextResponse.json({ error: err instanceof Error ? err.message : 'failed' }, { status: 500 })
  }
}
