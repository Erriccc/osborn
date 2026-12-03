// Run: cd frontend && npx tsx tests/github-signin.test.ts
import assert from 'node:assert/strict'
import { loginErrorPath, oauthRedirectTo } from '../src/lib/signin-href'
import { oauthStartError, otpSendError, signInReturnError } from '../src/lib/otp-resend'

const NETWORK_MESSAGE = otpSendError({ message: 'Failed to fetch' }, 'first').message // the OTP network rule, reused

// Always sends next: the callback's own default is / (the marketing page), not the dashboard.
assert.equal(oauthRedirectTo('https://www.voice-native.com', '/dashboard'), 'https://www.voice-native.com/auth/callback?next=%2Fdashboard')
assert.equal(oauthRedirectTo('http://localhost:3000', '/browser?a=1'), 'http://localhost:3000/auth/callback?next=%2Fbrowser%3Fa%3D1')

assert.equal(signInReturnError(null), null)
const failed = signInReturnError('auth')
assert.match(failed!, /did not finish/)
assert.match(signInReturnError('access_denied', 'The user denied')!, /cancelled/)
assert.match(signInReturnError('server_error', 'Error getting user email from external provider')!, /email address/)
assert.match(signInReturnError('access_denied', 'Email link is invalid or has expired')!, /cancelled/)
assert.match(signInReturnError('invalid_request', 'Email link is invalid or has expired')!, /did not finish/)
assert.equal(oauthStartError({ message: 'Failed to fetch' }), NETWORK_MESSAGE)
assert.equal(oauthStartError({ name: 'AuthRetryableFetchError', message: '' }), NETWORK_MESSAGE)
assert.equal(oauthStartError({ message: 'Unsupported provider: provider is not enabled' }), failed)
assert.equal(oauthStartError(null), failed)

assert.equal(loginErrorPath('auth', null, null), '/login?error=auth')
assert.equal(loginErrorPath('access_denied', 'x', '/browser'), '/login?error=access_denied&error_description=x&next=%2Fbrowser')


// One OAuth button for both providers, one style, no second signInWithOAuth call.
import { readFileSync } from 'node:fs'
const comp = (n: string) => readFileSync(new URL(`../src/components/${n}.tsx`, import.meta.url), 'utf8')
assert.equal((comp('OAuthSignInButton').match(/signInWithOAuth/g) ?? []).length, 1)
assert.ok(!/signInWithOAuth/.test(comp('EmailOtpLogin')) && /provider="google"/.test(comp('EmailOtpLogin')))
assert.ok(/provider="github"/.test(readFileSync(new URL('../src/app/login/page.tsx', import.meta.url), 'utf8')))

console.log('github-signin: ok')
