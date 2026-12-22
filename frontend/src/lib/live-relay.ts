import { createHmac } from 'crypto'
import { sameBytes } from '@/lib/standard-webhook'

/**
 * Multistream relay — pure helpers shared by the /live page and its API routes.
 *
 * The relay is a MediaMTX instance (MIT) that accepts the browser's camera over
 * WHIP and re-publishes it to the creator's own platform destinations. MediaMTX
 * never transcodes, so each destination gets one ffmpeg: video is copied (the
 * browser already emits H.264) and Opus audio is re-encoded to AAC, which is all
 * RTMP ingests accept. Measured cost is ~0.17 cores per live streamer.
 *
 * Destination URLs become arguments of the relay's `runOnAvailable` command, so
 * `isSafeRtmpUrl` is a security control, not a convenience. MediaMTX runs hooks
 * with shellquote.Split + exec, never a shell, so the risk is not shell
 * injection but *argument* injection: a "stream key" containing a quote and a
 * space could close its own argument and append extra ffmpeg flags. Rejecting
 * quotes and whitespace is what closes that.
 */

/**
 * Longest a broadcast may run before the publish token expires.
 * The token travels in the WHIP URL's query string, so anyone who captures
 * that URL can publish into the creator's path — and therefore to their
 * platforms — until it expires. Kept to one sitting rather than a whole day.
 */
export const PUBLISH_TTL_SECONDS = 4 * 60 * 60

/**
 * RTMP/RTMPS destinations we are willing to hand to a shell.
 *
 * Deliberately strict: scheme, then only characters that legitimately appear in
 * an ingest URL and a stream key. No whitespace, quotes, backticks, `$`, `;`,
 * `&`, `|`, `<`, `>`, `\` or newlines — the entire shell metacharacter set.
 * TikTok and BIGO keys are alphanumeric with `-`, `_` and `=`, so nothing real
 * is rejected by this.
 */
const RTMP_URL = /^rtmps?:\/\/[A-Za-z0-9._~\-]+(:\d{1,5})?\/[A-Za-z0-9._~\-/=?&%+:@]*$/

/** True when `url` is an RTMP(S) destination that is safe to pass to a shell. */
export function isSafeRtmpUrl(url: string): boolean {
  if (typeof url !== 'string') return false
  const u = url.trim()
  if (u.length === 0 || u.length > 512) return false
  return RTMP_URL.test(u)
}

/**
 * Join an ingest server URL and a stream key the way every encoder does.
 * Platforms hand these out as two fields; the relay needs one URL.
 */
export function joinIngest(server: string, key: string): string {
  return `${server.trim().replace(/\/+$/, '')}/${key.trim()}`
}

/**
 * The relay path for a user. Unguessable is not the security boundary (the
 * publish token is), but a per-user path keeps one creator's broadcast from
 * colliding with another's, and MediaMTX path names are restricted to this set.
 */
export function relayPath(userId: string): string {
  return `u_${userId.replace(/[^A-Za-z0-9]/g, '').slice(0, 32)}`
}

const mac = (secret: string, body: string): string =>
  createHmac('sha256', secret).update(body).digest('base64url')

/** Mint a publish token binding one path to one deadline. */
export function signPublishToken(secret: string, path: string, expiresAt: number): string {
  const body = `${path}.${expiresAt}`
  return `${body}.${mac(secret, body)}`
}

/**
 * Verify a publish token. Returns the path it authorises, or null.
 * Constant-time compare so a wrong token leaks nothing through timing.
 */
export function verifyPublishToken(secret: string, token: string, now = Date.now()): string | null {
  if (typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [path, expRaw, sig] = parts
  const exp = Number(expRaw)
  if (!Number.isFinite(exp) || exp * 1000 < now) return null
  if (!sameBytes(Buffer.from(sig), Buffer.from(mac(secret, `${path}.${expRaw}`)))) return null
  return path
}

/**
 * The relay-side command that fans one incoming stream out to every
 * destination. One ffmpeg per destination on purpose: with a single `tee`,
 * one platform dropping the connection tears down the other leg too.
 */
export function fanoutCommand(script: string, destinations: string[]): string {
  return [script, ...destinations.map((d) => `'${d}'`)].join(' ')
}
