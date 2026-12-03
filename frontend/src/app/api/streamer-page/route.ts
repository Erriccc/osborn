import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServer } from '@/lib/supabase-server'
import { applyEdit, cleanItems, isSlug, type Edit } from '@/lib/streamer-page'

/**
 * Owner-only editor API for a streamer page (#563). RLS limits every row to its
 * owner; visitors read through /s/<slug>, never here.
 *   GET                                   -> the caller's page (or null)
 *   POST {slug, title?, liveUrl?, items?} -> create or update the caller's page
 *   POST {edit: {op, ref, ...}}           -> one edit (add/remove/move/note)
 */
async function owner() {
  const supabase = await createSupabaseServer()
  const { data } = await supabase.auth.getUser()
  return { supabase, user: data.user }
}

export async function GET() {
  const { supabase, user } = await owner()
  if (!user) return NextResponse.json({ error: 'sign in' }, { status: 401 })
  const { data } = await supabase.from('streamer_pages').select('slug,title,live_url,items,updated_at').eq('owner_id', user.id).maybeSingle()
  return NextResponse.json({ page: data ?? null })
}

export async function POST(req: NextRequest) {
  const { supabase, user } = await owner()
  if (!user) return NextResponse.json({ error: 'sign in' }, { status: 401 })
  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 })
  }
  const { data: cur } = await supabase.from('streamer_pages').select('slug,title,live_url,items').eq('owner_id', user.id).maybeSingle()

  let items = cleanItems(cur?.items)
  if (body.edit) {
    const next = applyEdit(items, body.edit as Edit)
    if (!cur || !next) return NextResponse.json({ error: 'edit does not apply' }, { status: 409 })
    items = next
  } else if (body.items !== undefined) {
    items = cleanItems(body.items)
  }
  const slug = body.slug ?? cur?.slug
  if (!isSlug(slug)) return NextResponse.json({ error: 'slug: 3-40 lowercase letters, digits or dashes' }, { status: 400 })
  const liveUrl = body.liveUrl === undefined ? cur?.live_url ?? null : body.liveUrl || null
  if (liveUrl && !/^https:\/\/[^\s]+$/.test(liveUrl)) return NextResponse.json({ error: 'liveUrl must be https' }, { status: 400 })
  const row = {
    owner_id: user.id,
    slug,
    title: String(body.title ?? cur?.title ?? '').slice(0, 120),
    live_url: liveUrl,
    items,
    updated_at: new Date().toISOString(),
  }
  const { error } = await supabase.from('streamer_pages').upsert(row, { onConflict: 'owner_id' })
  if (error) return NextResponse.json({ error: error.code === '23505' ? 'slug taken' : 'save failed' }, { status: error.code === '23505' ? 409 : 500 })
  return NextResponse.json({ page: { slug, title: row.title, live_url: liveUrl, items } })
}
