/**
 * Shared key-moments clip — /m?d=<token> (#787). Modelled on the public /s/{slug}
 * page: same tokens, server component, no sign-in. The moments travel in the link
 * (`encodeMoments`), so nothing is stored; every field is checked and redacted
 * again on the way in, and the page is not indexed.
 */
import type { Metadata } from 'next'
import Link from 'next/link'
import { decodeMoments, momentKindTitle } from '@/lib/key-moments'

export const metadata: Metadata = { title: 'Key moments', robots: { index: false, follow: false } }

export default function MomentsClipPage({ searchParams }: { searchParams: { d?: string | string[] } }) {
  const d = Array.isArray(searchParams.d) ? searchParams.d[0] : searchParams.d
  const moments = d ? decodeMoments(d) : []
  return (
    <main className="min-h-screen bg-[var(--surface)] text-[var(--text-primary)]">
      <div className="max-w-2xl mx-auto px-5 py-10">
        <h1 className="text-xl font-semibold mb-1">Key moments</h1>
        <p className="text-sm text-[var(--text-muted)] mb-6">Moments from a conversation, shared by link. Anyone can write a link like this.</p>
        {moments.length ? (
          <ol className="space-y-2">
            {moments.map((m, i) => (
              <li key={i} className="rounded-lg border border-[var(--border-subtle)] px-4 py-3">
                <div className="text-xs text-[var(--text-secondary)] mb-0.5">
                  {momentKindTitle(m.kind)}{m.at > 0 && <> · <time dateTime={new Date(m.at).toISOString()}>{new Date(m.at).toISOString().slice(0, 16).replace('T', ' ')} UTC</time></>}
                </div>
                <div className="text-sm break-words">{m.label}</div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-[var(--text-secondary)]">This link has no moments to show.</p>
        )}
        <Link href="/" className="inline-block mt-8 text-sm text-[var(--accent)] hover:underline">Try Osborn</Link>
      </div>
    </main>
  )
}
