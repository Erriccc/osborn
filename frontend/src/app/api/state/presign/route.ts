// GET /api/state/presign?method=GET|PUT|POST|DELETE[&uploadId=…][&partNumber=…]
// — the only way a machine reaches the stateless-workspace store. Machine-authed
// like /api/phone/code: the sync token names exactly one instances row, so one
// user, and the response is a short-lived presigned URL for ONLY that user's
// workspace object. GET hydrates, PUT writes the whole object; the multipart
// verbs (POST = create or, with uploadId, complete; PUT with uploadId+partNumber
// = one part; DELETE with uploadId = abort) let a checkpoint stream from tar in
// fixed-size parts with no scratch disk.

import { NextResponse } from 'next/server'
import { bearerToken, syncTokenUserId } from '@/lib/sync-token-auth'
import { serviceClient } from '@/lib/sandbox-claims'
import { r2PresignConfig, presignR2, workspaceStateKey, R2_METHODS, type R2Method } from '@/lib/r2-presign'

const EXPIRES_SEC = 900 // outlives any one GET or part PUT; short enough to be useless if it leaks

export async function GET(request: Request) {
  const token = bearerToken(request)
  if (token.length < 16) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const cfg = r2PresignConfig()
  if (!cfg) return NextResponse.json({ error: 'State store not configured' }, { status: 503 })

  const params = new URL(request.url).searchParams
  const method = params.get('method') as R2Method
  if (!R2_METHODS.includes(method)) return NextResponse.json({ error: `method must be one of ${R2_METHODS.join(', ')}` }, { status: 400 })
  const uploadId = params.get('uploadId') || ''
  const partNumber = params.get('partNumber') || ''
  if (
    uploadId.length > 1024 || (partNumber && !/^[1-9]\d{0,4}$/.test(partNumber)) ||
    (method === 'DELETE' && !uploadId) || (method === 'PUT' && uploadId && !partNumber)
  ) {
    return NextResponse.json({ error: 'bad uploadId or partNumber' }, { status: 400 })
  }
  const subQuery: [string, string][] =
    method === 'POST' ? (uploadId ? [['uploadId', uploadId]] : [['uploads', '']])
    : method === 'DELETE' ? [['uploadId', uploadId]]
    : method === 'PUT' && uploadId ? [['partNumber', partNumber], ['uploadId', uploadId]]
    : []

  const admin = serviceClient()
  if (!admin) return NextResponse.json({ error: 'Server misconfigured' }, { status: 503 })
  const userId = await syncTokenUserId(admin, token)
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const key = workspaceStateKey(userId)
  return NextResponse.json(
    { url: presignR2(cfg, method, key, EXPIRES_SEC, subQuery), key, expiresIn: EXPIRES_SEC },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
