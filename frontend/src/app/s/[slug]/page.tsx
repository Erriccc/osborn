/**
 * Public streamer project page — /s/{slug} (#563).
 * Modelled on the public author index /p/{handle}: same header, tokens and card
 * style. Server component, signed-out visitors, no credit amounts (slice 3).
 * Item order and notes come from public_streamer_pages; status is read live from
 * GitHub (30 s fetch cache), so a close or removal shows within a minute.
 */
import Link from 'next/link'
import type { Metadata } from 'next'
import { createSupabaseAnon, SITE_URL } from '@/lib/supabase-anon'
import { cleanItems, isSlug, type ItemStatus } from '@/lib/streamer-page'
import { loadItemViews } from '@/lib/streamer-page-github'

export const revalidate = 30

interface PageParams {
  params: { slug: string }
}

async function getPage(slug: string) {
  if (!isSlug(slug)) return null
  const supabase = createSupabaseAnon()
  if (!supabase) return null
  const { data } = await supabase.from('public_streamer_pages').select('slug, title, live_url, items').eq('slug', slug).maybeSingle()
  return data ?? null
}

export async function generateMetadata({ params }: PageParams): Promise<Metadata> {
  const page = await getPage(params.slug)
  const title = page?.title || params.slug
  return { title, alternates: { canonical: `${SITE_URL}/s/${params.slug}` }, robots: page ? undefined : { index: false } }
}

const TONE: Record<ItemStatus | 'unavailable', string> = {
  open: 'text-[var(--text-secondary)] border-[var(--border-subtle)]',
  claimed: 'text-[var(--accent)] border-accent-dim/50',
  'in review': 'text-[var(--accent)] border-accent-dim/50',
  merged: 'text-[var(--text-primary)] border-[var(--border-subtle)]',
  closed: 'text-[var(--text-muted)] border-[var(--border-subtle)]',
  unavailable: 'text-[var(--text-muted)] border-[var(--border-subtle)]',
}

export default async function StreamerPage({ params }: PageParams) {
  const page = await getPage(params.slug)
  if (!page) {
    return (
      <main className="min-h-screen bg-[var(--background)] flex items-center justify-center">
        <p className="text-sm text-[var(--text-muted)]">No page here.</p>
      </main>
    )
  }
  const items = await loadItemViews(cleanItems(page.items))

  return (
    <main className="min-h-screen bg-[var(--background)] flex flex-col">
      <header className="sticky top-0 z-40 border-b border-[var(--border-subtle)] bg-background/80 backdrop-blur-md">
        <div className="max-w-4xl mx-auto px-5 h-14 flex items-center justify-between">
          <Link href="/" className="font-display font-semibold text-[15px] text-[var(--text-primary)] tracking-tight hover:opacity-80 transition-opacity">
            Voice Native
          </Link>
          {page.live_url && (
            <a href={page.live_url} className="text-[12.5px] text-[var(--accent)] hover:underline">
              Watch live →
            </a>
          )}
        </div>
      </header>
      <div className="w-full max-w-4xl mx-auto px-5 py-12 flex-1">
        <h1 className="font-display text-3xl font-medium text-[var(--text-primary)] tracking-tight">{page.title || page.slug}</h1>
        <p className="mt-1.5 text-[13px] text-[var(--text-secondary)]">
          {items.length} item{items.length === 1 ? '' : 's'}, in the order the streamer wants them worked on.
        </p>
        {items.length === 0 ? (
          <p className="mt-10 text-[var(--text-muted)] text-sm">Nothing listed yet.</p>
        ) : (
          <ol className="mt-8 grid gap-3">
            {items.map((it, i) => (
              <li key={`${it.repo}#${it.number}`}>
                <a href={it.url} className="group flex items-start gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-4 hover:border-accent-dim/50 transition-colors">
                  <span className="mt-0.5 w-6 shrink-0 text-[13px] text-[var(--text-muted)] tabular-nums">{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-display text-[15px] leading-snug text-[var(--text-primary)] group-hover:text-[var(--accent)] transition-colors">
                      {it.title ?? `${it.repo}#${it.number}`}
                    </span>
                    <span className="mt-0.5 block text-[12px] text-[var(--text-muted)]">
                      {it.repo}#{it.number} · {it.kind === 'pr' ? 'pull request' : 'issue'}
                      {it.claimer && it.status !== 'merged' && it.status !== 'closed' ? ` · ${it.claimer}` : ''}
                    </span>
                    {it.note && <span className="mt-2 block text-[13px] text-[var(--text-secondary)] leading-relaxed">{it.note}</span>}
                  </span>
                  <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11.5px] ${TONE[it.status]}`}>{it.status}</span>
                </a>
              </li>
            ))}
          </ol>
        )}
      </div>
    </main>
  )
}
