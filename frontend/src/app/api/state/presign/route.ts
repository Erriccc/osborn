// GET /api/state/presign?method=GET|PUT
//
// The only way a machine reaches the stateless-workspace store. It is
// MACHINE-authed: `Authorization: Bearer <OSBORN_SYNC_TOKEN>` — the per-user
// token the frontend already bakes into each machine for session export/import.
// The token resolves to exactly one `instances` row → one user_id, and the
// response is a short-lived presigned URL for ONLY that user's workspace
// object. The R2 bucket key never leaves this host (MACHINE_ENV_DENYLIST), so
// a machine can read or write its owner's state and nothing else.
//
// No session cookie: the caller is the agent process on the machine, not a
// browser. Fail closed on any missing piece.

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { r2PresignConfig, presignR2, workspaceStateKey } from '@/lib/r2-presign'

const EXPIRES_SEC = 900 // long enough for a multi-GB PUT; short enough to be useless if it leaks

export async function GET(req: NextRequest) {
  const cfg = r2PresignConfig()
  if (!cfg) return NextResponse.json({ error: 'State store not configured' }, { status: 503 })

  const auth = req.headers.get('authorization') || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const method = req.nextUrl.searchParams.get('method')
  if (method !== 'GET' && method !== 'PUT') {
    return NextResponse.json({ error: 'method must be GET or PUT' }, { status: 400 })
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return NextResponse.json({ error: 'Server misconfigured' }, { status: 503 })
  const supabase = createClient(url, key, { auth: { persistSession: false } })

  // The sync token IS the machine's identity: one row, one owner. Nothing the
  // caller sends can choose a different user.
  const { data: inst } = await supabase.from('instances').select('user_id').eq('sync_token', token).maybeSingle()
  const userId = inst?.user_id as string | undefined
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const objectKey = workspaceStateKey(userId)
  return NextResponse.json(
    { url: presignR2(cfg, method, objectKey, EXPIRES_SEC), key: objectKey, expiresIn: EXPIRES_SEC },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
