/**
 * Key-moments clip — /clip#<data>. Public, no sign-in, no server data: the moments
 * ride in the link's fragment (lib/moment-clip.ts). Modelled on the public /s/{slug}
 * page: same header, tokens and card style. Never indexed.
 */
import type { Metadata } from 'next'
import Link from 'next/link'
import ClipPlayer from './ClipPlayer'

export const metadata: Metadata = { title: 'Key moments', robots: { index: false, follow: false } }

export default function ClipPage() {
  return (
    <main className="min-h-screen bg-[var(--background)] flex flex-col">
      <header className="border-b border-[var(--border-subtle)]">
        <div className="max-w-2xl mx-auto px-5 h-14 flex items-center justify-between">
          <Link href="/" className="font-display font-semibold text-[15px] text-[var(--text-primary)] tracking-tight hover:opacity-80 transition-opacity">Voice Native</Link>
          <Link href="/" className="text-[13px] text-[var(--accent)] hover:opacity-80">Talk to your own engineer</Link>
        </div>
      </header>
      <div className="max-w-2xl w-full mx-auto px-5 py-10 flex-1">
        <h1 className="font-display text-2xl text-[var(--text-primary)] mb-1">Key moments</h1>
        <p className="text-sm text-[var(--text-muted)] mb-6">The turning points of a conversation with Osborn, in order. The text comes from the link and is not verified by Voice Native.</p>
        <ClipPlayer />
      </div>
    </main>
  )
}
