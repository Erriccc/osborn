// Pure rules for "Continue with GitHub" on /login (Supabase GitHub provider, backed by a GitHub App).
// A GitHub App ignores OAuth scopes, so none are requested.

/** Where Supabase sends the browser after GitHub; /auth/callback exchanges the code and applies `next`. */
export function githubRedirectTo(origin: string, next: string | null | undefined): string {
  const url = new URL('/auth/callback', origin)
  if (next && next !== '/dashboard') url.searchParams.set('next', next)
  return url.toString()
}

export const GITHUB_FAILED_MESSAGE = 'GitHub sign-in did not finish. Try again, or use an email code.'
export const GITHUB_DENIED_MESSAGE = 'GitHub sign-in was cancelled. Try again, or use an email code.'
export const GITHUB_NO_EMAIL_MESSAGE = 'GitHub did not share a verified email. Make one public in your GitHub settings, or use an email code.'
export const GITHUB_NETWORK_MESSAGE = 'Could not reach the server. Check your connection and try again.'

/** Message for an error from starting the GitHub sign-in (`signInWithOAuth`). */
export function githubStartError(err: { message?: string } | null | undefined): string {
  return /fetch|network/i.test(err?.message ?? '') ? GITHUB_NETWORK_MESSAGE : GITHUB_FAILED_MESSAGE
}

/** Message for the `error` / `error_description` GitHub or Supabase put on the way back (or our own `error=auth`), else null. */
export function signInReturnError(error: string | null | undefined, description?: string | null): string | null {
  if (!error) return null
  if (error === 'access_denied') return GITHUB_DENIED_MESSAGE
  if (/email/i.test(description ?? '')) return GITHUB_NO_EMAIL_MESSAGE
  return GITHUB_FAILED_MESSAGE
}

/** The /login URL the callback sends a failed sign-in to, keeping `next`. */
export function loginErrorPath(error: string, description: string | null, next: string | null): string {
  const q = new URLSearchParams({ error })
  if (description) q.set('error_description', description.slice(0, 200))
  if (next) q.set('next', next)
  return `/login?${q.toString()}`
}
