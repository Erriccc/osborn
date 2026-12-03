// Run: cd frontend && npx tsx tests/github-signin.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GITHUB_DENIED_MESSAGE, GITHUB_FAILED_MESSAGE, GITHUB_NETWORK_MESSAGE, GITHUB_NO_EMAIL_MESSAGE, githubRedirectTo, githubStartError, loginErrorPath, signInReturnError } from '../src/lib/github-signin'

assert.equal(githubRedirectTo('https://www.voice-native.com', '/dashboard'), 'https://www.voice-native.com/auth/callback')
assert.equal(githubRedirectTo('https://www.voice-native.com', null), 'https://www.voice-native.com/auth/callback')
assert.equal(githubRedirectTo('http://localhost:3000', '/browser?a=1'), 'http://localhost:3000/auth/callback?next=%2Fbrowser%3Fa%3D1')

assert.equal(signInReturnError(null), null)
assert.equal(signInReturnError('access_denied', 'The user denied'), GITHUB_DENIED_MESSAGE)
assert.equal(signInReturnError('server_error', 'Error getting user email from external provider'), GITHUB_NO_EMAIL_MESSAGE)
assert.equal(signInReturnError('auth'), GITHUB_FAILED_MESSAGE)
assert.equal(githubStartError({ message: 'Failed to fetch' }), GITHUB_NETWORK_MESSAGE)
assert.equal(githubStartError({ message: 'Unsupported provider: provider is not enabled' }), GITHUB_FAILED_MESSAGE)
assert.equal(githubStartError(null), GITHUB_FAILED_MESSAGE)

assert.equal(loginErrorPath('auth', null, null), '/login?error=auth')
assert.equal(loginErrorPath('access_denied', 'x', '/browser'), '/login?error=access_denied&error_description=x&next=%2Fbrowser')

// Wiring: the button asks for the github provider with no scopes; /login shows it; the callback returns errors to /login.
const src = (p: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', p), 'utf8')
const btn = src('components/GitHubSignInButton.tsx')
assert.match(btn, /provider: 'github'/)
assert.doesNotMatch(btn, /scopes\s*:/)
assert.match(src('app/login/page.tsx'), /<GitHubSignInButton /)
assert.match(src('app/auth/callback/route.ts'), /loginErrorPath/)
assert.doesNotMatch(src('app/auth/callback/route.ts'), /\/\?error=auth/)
console.log('github-signin: ok')
