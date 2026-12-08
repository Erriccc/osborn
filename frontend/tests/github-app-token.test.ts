// Run: cd frontend && npx --yes tsx tests/github-app-token.test.ts
// Spec (#949): the website mints GitHub App installation tokens; GITHUB_TOKEN overrides; tokens are cached.
import assert from 'node:assert/strict'
import { generateKeyPairSync, createVerify } from 'node:crypto'
import { appCredentials, appTokenPermissions, githubToken, githubTokenConfigured, resetAppTokenCache, signAppJwt } from '../src/lib/github-app-token'

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})
const NOW = Date.parse('2026-12-03T12:00:00Z')
const env = { LOOP_APP_CLIENT_ID: 'Iv1.abc', LOOP_APP_PRIVATE_KEY: privateKey }

function fakeFetch(expiresAt: string) {
  const calls: { url: string; method: string; auth: string }[] = []
  const bodies: any[] = []
  const f = (async (url: string, init: any) => {
    calls.push({ url, method: init?.method ?? 'GET', auth: init?.headers?.Authorization })
    if (url.endsWith('/installation')) return new Response(JSON.stringify({ id: 42 }), { status: 200 })
    bodies.push(init?.body)
    return new Response(JSON.stringify({ token: `ghs_${calls.length}`, expires_at: expiresAt, permissions: { issues: 'write', metadata: 'read' } }), { status: 201 })
  }) as unknown as typeof fetch
  return { f, calls, bodies }
}

// JWT claims and signature
const jwt = signAppJwt('Iv1.abc', privateKey, NOW)
const [h, b, s] = jwt.split('.')
assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url').toString()), { alg: 'RS256', typ: 'JWT' })
const claims = JSON.parse(Buffer.from(b, 'base64url').toString())
assert.equal(claims.iss, 'Iv1.abc')
assert.equal(claims.iat, NOW / 1000 - 60)
assert.ok(claims.exp - claims.iat <= 600 && claims.exp > NOW / 1000)
assert.ok(createVerify('RSA-SHA256').update(`${h}.${b}`).verify(publicKey, Buffer.from(s, 'base64url')))

// literal \n in the key is accepted
assert.ok(appCredentials({ ...env, LOOP_APP_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n') })!.privateKey.includes('\n'))

// configured when either source is present
assert.equal(githubTokenConfigured({}), false)
assert.equal(githubTokenConfigured({ GITHUB_TOKEN: 'x' }), true)
assert.equal(githubTokenConfigured(env), true)
assert.equal(githubTokenConfigured({ LOOP_APP_CLIENT_ID: 'only' }), false)

;(async () => {
  // the cache is per repo
  resetAppTokenCache()
  const two = fakeFetch('2026-12-03T13:00:00Z')
  const ta = await githubToken("o/a", env, two.f, NOW)
  const b2 = await githubToken('o/b', env, two.f, NOW)
  assert.notEqual(ta, b2)
  assert.equal(await githubToken('o/a', env, two.f, NOW), ta)

  // override order: explicit token wins, no network
  resetAppTokenCache()
  const none = fakeFetch('2026-12-03T13:00:00Z')
  assert.equal(await githubToken('Erriccc/osborn', { ...env, GITHUB_TOKEN: ' pat ' }, none.f, NOW), 'pat')
  assert.equal(await githubToken('Erriccc/osborn', { ...env, GITHUB_PERSONAL_ACCESS_TOKEN: 'pat2' }, none.f, NOW), 'pat2')
  assert.equal(none.calls.length, 0)
  assert.equal(await githubToken('Erriccc/osborn', {}, none.f, NOW), null)

  // mint, then reuse from cache
  const a = fakeFetch('2026-12-03T13:00:00Z')
  assert.equal(await githubToken('Erriccc/osborn', env, a.f, NOW), 'ghs_2')
  assert.equal(a.calls[0].url, 'https://api.github.com/repos/Erriccc/osborn/installation')
  assert.equal(a.calls[1].url, 'https://api.github.com/app/installations/42/access_tokens')
  assert.equal(a.calls[1].method, 'POST')
  assert.ok(a.calls[0].auth.startsWith('Bearer ') && a.calls[0].auth.split('.').length === 3)
  // the mint is scoped to one repo and issues:write; the grant GitHub reports is kept
  assert.deepEqual(JSON.parse(a.bodies[0]), { repositories: ['osborn'], permissions: { issues: 'write' } })
  assert.equal(appTokenPermissions('Erriccc/osborn').issues, 'write')
  // a path-like repo never reaches the network
  const n0 = a.calls.length
  assert.equal(await githubToken('../..', env, a.f, NOW), null)
  assert.equal(a.calls.length, n0)
  assert.equal(await githubToken('Erriccc/osborn', env, a.f, NOW + 30 * 60_000), 'ghs_2')
  assert.equal(a.calls.length, 2)

  // refresh inside the 5-minute margin
  assert.equal(await githubToken('Erriccc/osborn', env, a.f, NOW + 56 * 60_000), 'ghs_4')
  assert.equal(a.calls.length, 4)

  // failure returns null and caches nothing
  resetAppTokenCache()
  const bad = (async () => new Response('no', { status: 404 })) as unknown as typeof fetch
  assert.equal(await githubToken('Erriccc/osborn', env, bad, NOW), null)

  console.log('github-app-token: all passed')
})().catch((e) => { console.error(e); process.exit(1) })
