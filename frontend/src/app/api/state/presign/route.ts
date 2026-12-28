// GET /api/state/presign?method=GET|PUT
//
// The only way a machine reaches the stateless-workspace store. Machine-authed
// like /api/phone/code and /api/follow-through: `Authorization: Bearer
// <OSBORN_SYNC_TOKEN>` names exactly one instances row, so one user, and the
// response is a short-lived presigned URL for ONLY that user's workspace
// object. The R2 bucket key never leaves this host (MACHINE_ENV_DENYLIST).

import { NextResponse } from 'next/server'
import { bearerToken, syncTokenUserId } from '@/lib/sync-token-auth'
import { serviceClient } from '@/lib/sandbox-claims'
import { r2PresignConfig, presignR2, workspaceStateKey } from '@/lib/r2-presign'

const EXPIRES_SEC = 900 // long enough for a multi-GB PUT; short enough to be useless if it leaks

export async function GET(request: Request) {
  const cfg = r2PresignConfig()
  if (!cfg) return NextResponse.json({ error: 'State store not configured' }, { status: 503 })

  const token = bearerToken(request)
  if (token.length < 16) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const method = new URL(request.url).searchParams.get('method')
  if (method !== 'GET' && method !== 'PUT') {
    return NextResponse.json({ error: 'method must be GET or PUT' }, { status: 400 })
  }

  const admin = serviceClient()
  if (!admin) return NextResponse.json({ error: 'Server misconfigured' }, { status: 503 })
  const userId = await syncTokenUserId(admin, token)
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const key = workspaceStateKey(userId)
  return NextResponse.json(
    { url: presignR2(cfg, method, key, EXPIRES_SEC), key, expiresIn: EXPIRES_SEC },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
