'use client'

import type { SupabaseClient } from '@supabase/supabase-js'
import { useEffect, useState } from 'react'
import { nextAfterSignIn, oauthRedirectTo } from '@/lib/signin-href'
import { SIGN_IN_BUTTON_STYLE } from '@/components/SignInCard'
import { oauthStartError } from '@/lib/otp-resend'

const GOOGLE_MARK = [
  ['#4285F4', 'M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z'],
  ['#34A853', 'M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.33-1.58-5.04-3.7H.96v2.33A9 9 0 0 0 9 18z'],
  ['#FBBC05', 'M3.96 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.28-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3-2.33z'],
  ['#EA4335', 'M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3 2.33C4.67 5.16 6.66 3.58 9 3.58z'],
]

const GITHUB_MARK = 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.5 7.5 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z'

/** One OAuth sign-in button for every provider ("Continue with Google" / "Continue with GitHub").
 *  Same height as EmailOtpLogin's email field; `primary` fills it with the sign-in gradient, else it is bordered. GitHub asks for no extra scopes (permissions come from the GitHub App). */
export default function OAuthSignInButton({ supabase, provider, onStart, primary = false, describedBy }: { supabase: SupabaseClient; provider: 'google' | 'github'; onStart?: () => void; primary?: boolean; describedBy?: string }) {
  const name = provider === 'github' ? 'GitHub' : 'Google'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Back from the provider with the Back button (page restored from cache): the click is over.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) setBusy(false) }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])

  async function start() {
    if (busy) return
    setBusy(true); setError(null); onStart?.()
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: { redirectTo: oauthRedirectTo(window.location.origin, nextAfterSignIn()) },
      })
      if (error) { setError(oauthStartError(error)); setBusy(false) }
      // success: the browser is leaving for the provider
    } catch (e) {
      setError(oauthStartError(e as Error)); setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={start}
        disabled={busy}
        aria-describedby={describedBy}
        style={primary ? SIGN_IN_BUTTON_STYLE : undefined}
        className={'w-full h-11 rounded-lg font-semibold text-[15px] flex items-center justify-center gap-2 transition-all active:scale-[0.98] disabled:opacity-50 ' + (primary ? '' : 'border border-[var(--border)] bg-[var(--background)] text-[var(--text-primary)] hover:border-[var(--accent)]')}
      >
        {provider === 'google' && (
          <span className={primary ? 'flex h-[22px] w-[22px] items-center justify-center rounded-full bg-white' : 'flex'}>
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">{GOOGLE_MARK.map(([fill, d]) => <path key={fill} fill={fill} d={d} />)}</svg>
          </span>
        )}
        {provider === 'github' && (
          <svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d={GITHUB_MARK} /></svg>
        )}
        {busy ? `Opening ${name}…` : `Continue with ${name}`}
      </button>
      <p role="alert" className="text-red-400 text-[13px] text-center empty:sr-only">{error}</p>
    </div>
  )
}
