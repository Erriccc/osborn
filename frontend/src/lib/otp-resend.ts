// Pure rules for sign-in errors (EmailOtpLogin, OAuthSignInButton). EMAIL_RE is also used by session sharing.
// Supabase allows one OTP email per address every 60 seconds by default.
const RESEND_COOLDOWN_MS = 60_000

export const OTP_NEWEST_NOTE = 'Only the newest code works.'
export const INVALID_EMAIL_MESSAGE = 'Enter a valid email'
const CODE_REJECTED_MESSAGE = 'That code did not work. Codes expire, and a new request replaces the old one.'
const VERIFY_FAILED_MESSAGE = 'Could not check the code. Try again.'
const CODE_LIMIT_MESSAGE = 'Email codes are used up for now. Continue with Google or GitHub instead, or try again later.'
const NETWORK_MESSAGE = 'Could not reach the server. Check your connection and try again.'
const OAUTH_FAILED_MESSAGE = 'Sign-in did not finish. Try again, or use an email code.'
const OAUTH_DENIED_MESSAGE = 'Sign-in was cancelled. Try again, or use an email code.'
const OAUTH_NO_EMAIL_MESSAGE = 'The sign-in provider did not share an email address. Use an email code instead.'

type AuthErr = { status?: number; code?: string; name?: string; message?: string } | null | undefined

/** Whole seconds left before a resend is allowed (0 = allowed now). */
export function cooldownSecondsLeft(sentAt: number | null, now: number): number {
  if (sentAt == null) return 0
  return Math.max(0, Math.ceil((sentAt + RESEND_COOLDOWN_MS - now) / 1000))
}

/** A `sentAt` that makes cooldownSecondsLeft report `seconds` at `now`. */
export function sentAtForWait(seconds: number, now: number): number {
  return now + seconds * 1000 - RESEND_COOLDOWN_MS
}

export function resendLabel(secondsLeft: number, sending: boolean): string {
  if (sending) return 'Sending…'
  return secondsLeft > 0 ? `Resend code in ${secondsLeft}s` : 'Resend code'
}

/** Email shape: one @, no spaces, a dot in the domain (stricter than the browser's check, which accepts `a@b`). */
export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

const isNetwork = (e: NonNullable<AuthErr>) => e.name === 'AuthRetryableFetchError' || /failed to fetch/i.test(e.message ?? '')
/** Supabase's per-address wait ("...only request this after 42 seconds"), not the daily cap. */
const WAIT_RE = /after (\d+) seconds/i

/** The project's email-code allowance is used up (Supabase's free plan sends only a few a day), so a resend later will not help. */
export function isCodeLimitError(err: AuthErr): boolean {
  if (!err) return false
  if (WAIT_RE.test(err.message ?? '')) return false
  return err.status === 429 || err.code === 'over_email_send_rate_limit' || err.code === 'over_request_rate_limit' || /rate limit|rate_limit|too many/i.test(err.message ?? '')
}

/** Plain-words message for a failed send, never the raw provider string. `waitSeconds` is the server's wait, if it gave one. */
export function otpSendError(err: AuthErr, kind: 'first' | 'resend'): { message: string; waitSeconds: number | null } {
  const what = kind === 'first' ? 'a code' : 'a new code'
  if (!err) return { message: `Could not send ${what}. Try again.`, waitSeconds: null }
  const secs = WAIT_RE.exec(err.message ?? '')
  if (secs) {
    const n = Number(secs[1])
    return { message: `Please wait ${n} seconds before asking for another code.`, waitSeconds: n }
  }
  if (isCodeLimitError(err)) return { message: CODE_LIMIT_MESSAGE, waitSeconds: null }
  if (err.code === 'email_address_invalid') return { message: INVALID_EMAIL_MESSAGE, waitSeconds: null }
  if (isNetwork(err)) return { message: NETWORK_MESSAGE, waitSeconds: null }
  return { message: `Could not send ${what}. Try again.`, waitSeconds: null }
}

/**
 * Only Supabase's "invalid or expired token" answer is a wrong code. A rate
 * limit, network error or 5xx says nothing about the code.
 */
export function isWrongCodeError(error: { code?: unknown; status?: unknown; message?: unknown } | null | undefined): boolean {
  if (!error) return false
  if (error.code === 'otp_expired') return true
  return error.status === 403 && /expired|invalid/i.test(String(error.message ?? ''))
}

/** Plain-words message for a failed code check. */
export function otpVerifyError(err: AuthErr): string {
  if (!err) return VERIFY_FAILED_MESSAGE
  if (isWrongCodeError(err)) return CODE_REJECTED_MESSAGE
  if (isNetwork(err)) return NETWORK_MESSAGE
  return VERIFY_FAILED_MESSAGE
}

/** Message for an error from starting an OAuth sign-in (`signInWithOAuth`). */
export function oauthStartError(err: AuthErr): string {
  return err && isNetwork(err) ? NETWORK_MESSAGE : OAUTH_FAILED_MESSAGE
}

/** Message for the `error` / `error_description` the provider or Supabase put on the way back (or the callback's own `error=auth`), else null. */
export function signInReturnError(error: string | null | undefined, description?: string | null): string | null {
  if (!error) return null
  if (error === 'access_denied') return OAUTH_DENIED_MESSAGE
  if (/user email from external provider/i.test(description ?? '')) return OAUTH_NO_EMAIL_MESSAGE
  return OAUTH_FAILED_MESSAGE
}
