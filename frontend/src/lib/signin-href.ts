/** A `next` value as a path on `origin`, else `fallback`. Refused: a path starting with `//` (from
 *  `/.//evil.com`; it would leave the site) and /login (a nested ?next would chain redirects). */
export function sameSitePath(next: string | null | undefined, origin: string, fallback = '/dashboard'): string {
  if (!next) return fallback
  try {
    const u = new URL(next, origin)
    const path = u.pathname + u.search + u.hash
    return u.origin === new URL(origin).origin && !path.startsWith('//') && !/^\/login\/*$/.test(u.pathname) ? path : fallback
  } catch { return fallback }
}

/** Where /login sends a signed-in user (email code, GitHub or Google): this page's same-site ?next, else the dashboard. Client-only. */
export function nextAfterSignIn(): string {
  return sameSitePath(new URLSearchParams(window.location.search).get('next'), window.location.origin)
}

/** OAuth `redirectTo`: /auth/callback exchanges the code and applies `next` (always sent: the callback's own default is `/`). */
export function oauthRedirectTo(origin: string, next: string): string {
  const url = new URL('/auth/callback', origin)
  url.searchParams.set('next', next)
  return url.toString()
}

/** The /login URL /auth/callback sends a failed sign-in to, keeping `next`. */
export function loginErrorPath(error: string, description: string | null, next: string | null): string {
  const q = new URLSearchParams({ error })
  if (description) q.set('error_description', description.slice(0, 200))
  if (next) q.set('next', next)
  return `/login?${q.toString()}`
}

/** Sign-in link that returns to `path` afterwards; /login applies `sameSitePath`. */
export function signInHref(path: string): string {
  return '/login?next=' + encodeURIComponent(path)
}

/** Sign-in link that returns to the current page. Client-only (reads `window`): call it in an event
 *  handler, an effect, or a branch that renders only after mount, never in server-rendered output. */
export function signInHere(): string {
  return signInHref(window.location.pathname + window.location.search)
}
