// A revoked CLAUDE_CODE_OAUTH_TOKEN must read as signed out; a blip must not.
// Run: npx tsx agent/tests/claude-oauth-verify.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fakeHome = mkdtempSync(join(tmpdir(), 'osb-oauthverify-'))
process.env.HOME = fakeHome
process.env.CLAUDE_CONFIG_DIR = join(fakeHome, '.claude')
process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-test-token'

const { isClaudeAuthenticated, verifyClaudeOAuthToken } = await import('../src/claude-auth.js')

const realFetch = globalThis.fetch
const answer = (status: number | Error) => {
  globalThis.fetch = (async () => {
    if (status instanceof Error) throw status
    return new Response('{}', { status })
  }) as typeof fetch
}

let pass = 0
const t = async (name: string, fn: () => unknown) => {
  try { await fn(); pass++; console.log('ok   ', name) } catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message).split('\n')[0]); process.exitCode = 1 }
}

await t('token present is trusted before any probe', () => {
  assert.equal(isClaudeAuthenticated(), true)
})
await t('a network error is ambiguous and keeps the token trusted', async () => {
  answer(new Error('offline'))
  assert.equal(await verifyClaudeOAuthToken(), null)
  assert.equal(isClaudeAuthenticated(), true)
})
await t('a 500 is ambiguous and keeps the token trusted', async () => {
  answer(500)
  assert.equal(await verifyClaudeOAuthToken(), null)
  assert.equal(isClaudeAuthenticated(), true)
})
await t('a 401 reports signed out', async () => {
  answer(401)
  assert.equal(await verifyClaudeOAuthToken(), 'revoked')
  assert.equal(isClaudeAuthenticated(), false)
})
await t('a different token is not covered by the old verdict', async () => {
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-new-token'
  assert.equal(isClaudeAuthenticated(), true)
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-test-token'
  assert.equal(isClaudeAuthenticated(), false)
})
await t('a 200 clears the verdict', async () => {
  answer(200)
  assert.equal(await verifyClaudeOAuthToken(), 'ok')
  assert.equal(isClaudeAuthenticated(), true)
})
await t('a token with a trailing newline is covered by the verdict', async () => {
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-nl-token'
  answer(401)
  assert.equal(await verifyClaudeOAuthToken(), 'revoked')
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-nl-token\n'
  assert.equal(isClaudeAuthenticated(), false)
})
await t('an ok verdict is remembered and not probed again', async () => {
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-memo-token'
  answer(200)
  assert.equal(await verifyClaudeOAuthToken(), 'ok')
  answer(new Error('should not be called'))
  assert.equal(await verifyClaudeOAuthToken(), 'ok')
})
await t('no token means nothing to verify', async () => {
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN
  assert.equal(await verifyClaudeOAuthToken(), null)
})

globalThis.fetch = realFetch
console.log(`${pass} passed`)
