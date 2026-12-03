// Run: cd frontend && npx tsx tests/github-signin.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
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
assert.equal(oauthStartError({ message: 'Failed to fetch' }), NETWORK_MESSAGE)
assert.equal(oauthStartError({ name: 'AuthRetryableFetchError', message: '' }), NETWORK_MESSAGE)
assert.equal(oauthStartError({ message: 'Unsupported provider: provider is not enabled' }), failed)
assert.equal(oauthStartError(null), failed)

assert.equal(loginErrorPath('auth', null, null), '/login?error=auth')
assert.equal(loginErrorPath('access_denied', 'x', '/browser'), '/login?error=access_denied&error_description=x&next=%2Fbrowser')

// Wiring: the button asks for the github provider with no scopes; /login shows it; the callback returns errors to /login.
const src = (p: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', p), 'utf8')
const btn = src('components/GitHubSignInButton.tsx')
assert.match(btn, /provider: 'github'/)
assert.doesNotMatch(btn, /scopes\s*:/)
const page = src('app/login/page.tsx')
assert.match(page, /<GitHubSignInButton /)
assert.match(page, /signInReturnError\(q\.get\('error'\), q\.get\('error_description'\)\)/)
assert.match(src('app/auth/callback/route.ts'), /loginErrorPath/)
assert.doesNotMatch(src('app/auth/callback/route.ts'), /\/\?error=auth/)
assert.match(page, /history\.replaceState/)
console.log('github-signin: ok')
