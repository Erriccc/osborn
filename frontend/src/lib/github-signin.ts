// Pure rules for "Continue with GitHub" on /login (Supabase GitHub provider, backed by a GitHub App).
// A GitHub App ignores OAuth scopes, so none are requested.
import { NETWORK_MESSAGE, isNetwork, type AuthErr } from '@/lib/otp-resend'

/** Where Supabase sends the browser after GitHub; /auth/callback exchanges the code and applies `next`
 *  (always sent: the callback's own default is `/`, the marketing page, not the dashboard). */
export function oauthRedirectTo(origin: string, next: string): string {
  const url = new URL('/auth/callback', origin)
  url.searchParams.set('next', next)
  return url.toString()
}

const FAILED_MESSAGE = 'Sign-in did not finish. Try again, or use an email code.'
const DENIED_MESSAGE = 'Sign-in was cancelled. Try again, or use an email code.'
const NO_EMAIL_MESSAGE = 'The sign-in provider did not share an email address. Use an email code instead.'

/** Message for an error from starting the GitHub sign-in (`signInWithOAuth`). */
export function githubStartError(err: AuthErr): string {
  return err && isNetwork(err) ? NETWORK_MESSAGE : FAILED_MESSAGE
}

/** Message for the `error` / `error_description` GitHub or Supabase put on the way back (or our own `error=auth`), else null. */
export function signInReturnError(error: string | null | undefined, description?: string | null): string | null {
  if (!error) return null
  if (error === 'access_denied') return DENIED_MESSAGE
  if (/email/i.test(description ?? '')) return NO_EMAIL_MESSAGE
  return FAILED_MESSAGE
}

/** The /login URL the callback sends a failed sign-in to, keeping `next`. */
export function loginErrorPath(error: string, description: string | null, next: string | null): string {
  const q = new URLSearchParams({ error })
  if (description) q.set('error_description', description.slice(0, 200))
  if (next) q.set('next', next)
  return `/login?${q.toString()}`
}
