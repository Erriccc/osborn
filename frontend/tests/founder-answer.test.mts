// Run: cd frontend && npx --yes tsx tests/founder-answer.test.mts
// Spec (#1003): a spoken needs:founder answer posts through the GitHub App installation token when no GITHUB_TOKEN is set.
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { resetAppTokenCache } from '../src/lib/github-app-token'
import { postFounderAnswer } from '../src/lib/github-issue-mirror'

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
delete process.env.GITHUB_TOKEN
delete process.env.GITHUB_PERSONAL_ACCESS_TOKEN

const calls: { url: string; method: string; auth: string; body?: string }[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (url: string, init: any) => {
  calls.push({ url, method: init?.method ?? 'GET', auth: init?.headers?.Authorization, body: init?.body })
  if (url.endsWith('/installation')) return new Response(JSON.stringify({ id: 42 }), { status: 200 })
  if (url.includes('/access_tokens')) return new Response(JSON.stringify({ token: 'ghs_app', expires_at: new Date(Date.now() + 3600e3).toISOString(), permissions: { issues: 'write' } }), { status: 201 })
  if (url.endsWith('/comments')) return new Response(JSON.stringify({ html_url: 'https://github.com/o/r/issues/612#issuecomment-1' }), { status: 201 })
  return new Response('{}', { status: 200 })
}) as typeof fetch

async function main() {
  let r: Awaited<ReturnType<typeof postFounderAnswer>>
  // no token at all: refused with a reason, nothing posted
  resetAppTokenCache()
  r = await postFounderAnswer('o/r', 612, 'use option B')
  assert.equal(r.ok, false)
  assert.equal(calls.length, 0)

  // App credentials only: the comment and the label removal go out with the installation token, flagged asBot
  process.env.LOOP_APP_CLIENT_ID = 'Iv1.abc'
  process.env.LOOP_APP_PRIVATE_KEY = privateKey
  resetAppTokenCache()
  r = await postFounderAnswer('o/r', 612, 'use option B')
  assert.deepEqual(r.ok && { url: r.url, labelRemoved: r.labelRemoved, asBot: r.asBot }, { url: 'https://github.com/o/r/issues/612#issuecomment-1', labelRemoved: true, asBot: true })
  const post = calls.find((c) => c.url.endsWith('/issues/612/comments'))!
  assert.equal(post.method, 'POST')
  assert.equal(post.auth, 'Bearer ghs_app')
  assert.equal(JSON.parse(post.body!).body, '/agent use option B')
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.includes('/issues/612/labels/')))

  // an explicit token wins and posts as the owner
  process.env.GITHUB_TOKEN = 'ghp_owner'
  calls.length = 0
  r = await postFounderAnswer('o/r', 612, 'x')
  assert.equal(r.ok && r.asBot, false)
  assert.equal(calls.find((c) => c.url.endsWith('/comments'))!.auth, 'Bearer ghp_owner')

  globalThis.fetch = realFetch
  console.log('founder-answer: passed')
}
main().catch((e) => { console.error(e); process.exit(1) })
