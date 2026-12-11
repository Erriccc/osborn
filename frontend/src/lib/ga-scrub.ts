// URL scrubbing for the GA4 tag (#1044). Nothing user-specific may reach
// Google: no query string (chat URLs carry ?session=<uuid>&workingDirectory=),
// no hash, no ids/handles in the path, and no document.title (chat tabs show
// the session title, /p/{handle} shows the handle; the tag sends SITE_NAME).

// Routes whose dynamic segment is user data: /library/[id], /p/[handle],
// /p/[handle]/[slug], /s/[slug]. /use-cases/[slug] is static marketing copy.
const ROUTE_PLACEHOLDERS: [RegExp, string][] = [
  [/^\/library\/[^/]+/, '/library/:id'],
  [/^\/p\/[^/]+\/[^/]+/, '/p/:handle/:slug'],
  [/^\/p\/[^/]+/, '/p/:handle'],
  [/^\/s\/[^/]+/, '/s/:slug'],
]

const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i
const HEX = /^[0-9a-f]{12,}$/i
// Long opaque tokens (base64url etc.): 20+ chars mixing letters and digits.
const TOKEN = /^(?=.*\d)(?=.*[a-z])[A-Za-z0-9_-]{20,}$/i

function isIdLike(segment: string): boolean {
  let s = segment
  try { s = decodeURIComponent(segment) } catch { /* keep raw */ }
  return UUID.test(s) || HEX.test(s) || TOKEN.test(s) || s.includes('@')
}

/** Path only, with user-data segments replaced by placeholders. */
export function scrubPath(pathname: string): string {
  let path = (pathname || '/').split(/[?#]/)[0] || '/'
  for (const [re, placeholder] of ROUTE_PLACEHOLDERS) {
    if (re.test(path)) { path = path.replace(re, placeholder); break }
  }
  return path
    .split('/')
    .map((seg) => (seg && !seg.startsWith(':') && isIdLike(seg) ? ':id' : seg))
    .join('/')
}

/** origin + scrubbed path; no query, no hash. */
export function scrubLocation(origin: string, pathname: string): string {
  return origin + scrubPath(pathname)
}

/** Same-site referrer -> origin + scrubbed path; cross-site -> origin only;
 *  empty or unparseable -> ''. */
export function scrubReferrer(referrer: string, currentOrigin: string): string {
  if (!referrer) return ''
  let url: URL
  try { url = new URL(referrer) } catch { return '' }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
  if (url.origin !== currentOrigin) return url.origin
  return url.origin + scrubPath(url.pathname)
}
