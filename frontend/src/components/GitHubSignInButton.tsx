'use client'

import type { SupabaseClient } from '@supabase/supabase-js'
import { useEffect, useState } from 'react'
import { nextAfterSignIn } from '@/lib/signin-href'
import { oauthRedirectTo, githubStartError, signInReturnError } from '@/lib/github-signin'

/** "Continue with GitHub": Supabase OAuth, no scopes (the provider is a GitHub App). Modelled on
 *  EmailOtpLogin's email field: same height, border and tokens. */
export default function GitHubSignInButton({ supabase }: { supabase: SupabaseClient }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // A failed return trip: /auth/callback sends ?error=…&error_description=… back to /login.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const msg = signInReturnError(q.get('error'), q.get('error_description'))
    setError(msg)
    if (msg) { // shown once: drop it from the URL so a reload or a shared link does not repeat it
      q.delete('error'); q.delete('error_description')
      const rest = q.toString()
      window.history.replaceState(null, '', window.location.pathname + (rest ? `?${rest}` : ''))
    }
  }, [])

  async function start() {
    if (busy) return
    setBusy(true); setError(null)
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'github',
        options: { redirectTo: oauthRedirectTo(window.location.origin, nextAfterSignIn()) },
      })
      if (error) { setError(githubStartError(error)); setBusy(false) }
      // success: the browser is leaving for github.com
    } catch (e) {
      setError(githubStartError(e as Error)); setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3" aria-hidden="true">
        <span className="h-px flex-1 bg-[var(--border)]" />
        <span className="text-[var(--text-muted)] text-[11px] uppercase tracking-wider">or</span>
        <span className="h-px flex-1 bg-[var(--border)]" />
      </div>
      <button
        type="button"
        onClick={start}
        disabled={busy}
        className="w-full h-11 rounded-lg border border-[var(--border)] bg-[var(--background)] text-[var(--text-primary)] font-semibold text-[15px] flex items-center justify-center gap-2 transition-all active:scale-[0.98] hover:border-[var(--accent)] disabled:opacity-50"
      >
        <svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.5 7.5 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
        </svg>
        {busy ? 'Opening GitHub…' : 'Continue with GitHub'}
      </button>
      <p role="alert" className="text-red-400 text-[13px] text-center empty:sr-only">{error}</p>
    </div>
  )
}
