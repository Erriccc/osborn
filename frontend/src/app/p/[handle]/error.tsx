'use client'

export default function HandleError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="min-h-screen bg-[var(--background)] flex flex-col items-center justify-center px-5 text-center">
      <h1 className="font-display text-3xl font-medium text-[var(--text-primary)] tracking-tight">Something went wrong</h1>
      <p className="mt-2 text-[13px] text-[var(--text-secondary)]">We could not load this page. Try again in a moment.</p>
      <button onClick={reset} className="mt-6 text-[13px] text-[var(--accent)] hover:opacity-80 transition-opacity">
        Try again
      </button>
    </main>
  )
}
