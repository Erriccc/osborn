import Link from 'next/link'

export const metadata = { title: 'Not found', robots: { index: false, follow: false } }

export default function HandleNotFound() {
  return (
    <main className="min-h-screen bg-[var(--background)] flex flex-col items-center justify-center px-5 text-center">
      <h1 className="font-display text-3xl font-medium text-[var(--text-primary)] tracking-tight">No one here yet</h1>
      <p className="mt-2 text-[13px] text-[var(--text-secondary)]">Nothing is published under this name.</p>
      <Link href="/login" className="mt-6 text-[13px] text-[var(--accent)] hover:opacity-80 transition-opacity">
        Start your own →
      </Link>
    </main>
  )
}
