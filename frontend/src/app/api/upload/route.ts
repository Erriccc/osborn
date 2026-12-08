import { NextResponse } from 'next/server'
import { createSupabaseServer } from '@/lib/supabase-server'
import { STORAGE_BUCKET, safeSegment, serviceStorageClient, signPath } from '@/lib/storage-url'

/**
 * POST /api/upload — server-side Supabase Storage upload for agent workspace files.
 *
 * This mirrors the browser-side `uploadFile()` in `lib/supabase.ts` that the
 * frontend uses for user attachments, but runs on the server so the agent can
 * call it without embedding Supabase credentials in the agent container.
 *
 * Why this exists: when the agent sends workspace artifacts (cv.md, reports,
 * resume.pdf, etc.) back to the frontend via the LiveKit data channel, the raw
 * file content blows through the WebRTC SCTP data channel limits (~256KB
 * theoretical, ~50KB practical under concurrent pressure). The publisher PC
 * enters a zombie state and every subsequent send fails with
 * "could not establish publisher connection: timeout". We hit this with a
 * 480KB evaluation PDF and a 110KB search index on session resume.
 *
 * By uploading to Supabase Storage and passing just the URL (~100 bytes) via
 * the data channel, file size becomes irrelevant — the frontend fetches the
 * content directly from Supabase on demand.
 *
 * Accepts multipart/form-data with a `file` field and optional `folder` field
 * (defaults to "artifacts"). Returns `{ success, url, fileName, size, storagePath }`.
 *
 * The bucket is private: the returned `url` is a signed link that lapses after a
 * week (`storagePath` stays valid; /api/session-files signs it again).
 */
export async function POST(req: Request) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!supabaseUrl) {
    return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 503 })
  }

  let file: File
  let folder: string
  let sessionId: string
  try {
    const form = await req.formData()
    const fileField = form.get('file')
    // Duck-type instead of `instanceof File`: Node runtimes without the global
    // File class throw ReferenceError there, which broke every non-browser
    // client (curl/agents) with "File is not defined".
    if (!fileField || typeof fileField === 'string' || typeof (fileField as Blob).arrayBuffer !== 'function') {
      return NextResponse.json(
        { success: false, error: 'Missing `file` field in multipart form' },
        { status: 400 },
      )
    }
    file = fileField as File
    folder = (form.get('folder') as string) || 'artifacts'
    sessionId = (form.get('sessionId') as string) || ''
  } catch (err) {
    return NextResponse.json(
      { success: false, error: `Failed to parse multipart form: ${(err as Error).message}` },
      { status: 400 },
    )
  }

  // The bucket is private with per-user policies (migration 028): a signed-in
  // caller writes under their own id, taken from the session and never from the
  // form. A caller with no session (the agent, curl) writes through the service
  // role under `guest/`, or is refused when this host has no service key.
  const supabase = await createSupabaseServer()
  const { data: auth } = await supabase.auth.getUser()
  const user = auth.user
  const client = user ? supabase : serviceStorageClient()
  if (!client) {
    return NextResponse.json({ success: false, error: 'Not signed in' }, { status: 401 })
  }

  // Path: {owner}/{sessionId}/{folder}/{fileName}, owner = user id or `guest`.
  // The original file name is kept and upsert is on, so the same file keeps one
  // key (and one object) across session resumes.
  const safe = safeSegment
  const noDots = (s: string) => safe(s).replace(/\./g, '') // dots not allowed in id segments
  const safeSessionId = noDots(sessionId)
  const safeFolder = folder.split('/').map(safe).filter((p) => p && p !== '..').join('/') || 'artifacts'
  const safeFileName = safe(file.name) || `unnamed-${Date.now()}.bin`

  const pathParts: string[] = [user ? user.id : 'guest']
  if (safeSessionId) pathParts.push(safeSessionId)
  pathParts.push(safeFolder, safeFileName)
  const storagePath = pathParts.join('/')

  const { error: uploadError } = await client.storage
    .from(STORAGE_BUCKET)
    .upload(storagePath, file, {
      cacheControl: '3600',
      // upsert: true — overwrite the same storage key on repeat uploads of
      // the same file so URLs stay stable and the bucket doesn't accumulate
      // duplicates. The alternative (timestamped paths + upsert: false) was
      // creating ~20 duplicate copies per session resume.
      upsert: true,
    })

  if (uploadError) {
    console.error('[upload] Supabase upload failed:', uploadError)
    return NextResponse.json(
      { success: false, error: uploadError.message },
      { status: 500 },
    )
  }

  const url = await signPath(client, storagePath)
  if (!url) {
    return NextResponse.json({ success: false, error: 'Could not sign the uploaded file' }, { status: 500 })
  }

  return NextResponse.json({
    success: true,
    url,
    fileName: file.name,
    fileType: file.type,
    size: file.size,
    storagePath,
  })
}
