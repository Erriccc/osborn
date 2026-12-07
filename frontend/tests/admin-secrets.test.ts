// Guards on what an admin write can put onto a user's machine.
// Run: npx tsx frontend/tests/admin-secrets.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  WRITABLE_KEYS, USER_WRITABLE_KEYS, ROUTING_KEYS, isWritableKey, pickWritableValues,
  splitByWriteChannel, validateProviderPin, FORCEABLE_PROVIDERS, tallyOutcomes, isPartialRollout,
} from '../src/lib/admin-secrets.js'

let pass = 0
const t = (name: string, fn: () => unknown) => {
  try { fn(); pass++; console.log('  ok ', name) }
  catch (e: any) { console.log('  FAIL', name, '\n      ', String(e?.message).split('\n')[0]); process.exitCode = 1 }
}

// ── allowlist ───────────────────────────────────────────────────────────────
t('platform/infra keys are never writable', () => {
  for (const k of ['FLY_API_TOKEN', 'LIVEKIT_API_SECRET', 'OSBORN_SYNC_TOKEN', 'SUPABASE_SERVICE_ROLE_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) {
    assert.equal(isWritableKey(k), false, `${k} must not be writable from /admin`)
  }
})
t('the model-routing keys and the two provider keys are writable', () => {
  for (const k of ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'OSBORN_FORCE_PROVIDER', 'OSBORN_FALLBACK_MODEL']) {
    assert.equal(isWritableKey(k), true)
  }
})
t('the USER-writable set mirrors the agent USER_SECRET_KEYS list', () => {
  // A drift means the UI offers a credential field whose write the machine
  // silently rejects.
  const src = readFileSync(new URL('../../agent/src/env-keys.ts', import.meta.url), 'utf-8')
  const block = src.split('export const USER_SECRET_KEYS: string[] = [')[1]?.split(']')[0] ?? ''
  const agentKeys = [...block.matchAll(/'([A-Z0-9_]+)'/g)].map((m) => m[1])
  assert.deepEqual([...USER_WRITABLE_KEYS].sort(), agentKeys.sort())
})
t('the routing keys are NOT user-writable — that is the whole point', () => {
  // /secrets authenticates with the machine's own sync token, which the user
  // holds. A routing key in that list would let any user pin their machine to an
  // expensive model billed to a key shared across the fleet.
  const src = readFileSync(new URL('../../agent/src/env-keys.ts', import.meta.url), 'utf-8')
  const block = src.split('export const USER_SECRET_KEYS: string[] = [')[1]?.split(']')[0] ?? ''
  const agentKeys = [...block.matchAll(/'([A-Z0-9_]+)'/g)].map((m) => m[1])
  for (const k of ROUTING_KEYS) {
    assert.ok(!agentKeys.includes(k), `${k} must not be user-writable on the agent`)
    assert.ok(!USER_WRITABLE_KEYS.includes(k), `${k} must not be in the user-writable set`)
    assert.ok(WRITABLE_KEYS.includes(k), `${k} must still be admin-writable`)
  }
})
t('splitByWriteChannel routes credentials and routing to different channels', () => {
  const { credentials, routing } = splitByWriteChannel({
    ANTHROPIC_API_KEY: 'sk-ant-x', OSBORN_FORCE_PROVIDER: 'openrouter', OSBORN_FALLBACK_MODEL: 'm',
  })
  assert.deepEqual(credentials, { ANTHROPIC_API_KEY: 'sk-ant-x' })
  assert.deepEqual(routing, { OSBORN_FORCE_PROVIDER: 'openrouter', OSBORN_FALLBACK_MODEL: 'm' })
  assert.deepEqual(ROUTING_KEYS.filter((k) => USER_WRITABLE_KEYS.includes(k)), [], 'no routing key may be user-writable')
})
t('a routing-only write produces no credential call at all', () => {
  const { credentials, routing } = splitByWriteChannel({ OSBORN_FALLBACK_MODEL: 'deepseek/x' })
  assert.equal(Object.keys(credentials).length, 0)
  assert.equal(Object.keys(routing).length, 1)
})
t('the provider list mirrors the agent FORCEABLE_PROVIDERS', () => {
  const src = readFileSync(new URL('../../agent/src/claude-auth.ts', import.meta.url), 'utf-8')
  const block = src.split('const FORCEABLE_PROVIDERS: ActiveProvider[] = [')[1]?.split(']')[0] ?? ''
  const agentProviders = [...block.matchAll(/'([a-z]+)'/g)].map((m) => m[1])
  assert.deepEqual([...FORCEABLE_PROVIDERS].sort(), agentProviders.sort())
})

// ── values parsing ──────────────────────────────────────────────────────────
t('a non-object values body is rejected, not coerced', () => {
  for (const bad of [null, undefined, 'ANTHROPIC_API_KEY=x', 42, ['ANTHROPIC_API_KEY']]) {
    const r = pickWritableValues(bad)
    assert.equal(r.ok, false, `${JSON.stringify(bad)} should be rejected`)
  }
})
t('one bad key fails the whole request (no partial apply)', () => {
  const r = pickWritableValues({ ANTHROPIC_API_KEY: 'sk-ant-x', FLY_API_TOKEN: 'FlyV1 ...' })
  assert.equal(r.ok, false)
  assert.match((r as { error: string }).error, /FLY_API_TOKEN/)
})
t('an empty map is rejected rather than reported as a successful no-op', () => {
  assert.equal(pickWritableValues({}).ok, false)
})
t('a non-string value becomes a delete, never the literal "null"', () => {
  const r = pickWritableValues({ ANTHROPIC_API_KEY: null })
  assert.equal(r.ok, true)
  assert.equal((r as { values: Record<string, string> }).values.ANTHROPIC_API_KEY, '')
})
t('an empty string is kept as the delete sentinel', () => {
  const r = pickWritableValues({ OPENROUTER_API_KEY: '' })
  assert.equal(r.ok, true)
  assert.equal((r as { values: Record<string, string> }).values.OPENROUTER_API_KEY, '')
})

// ── provider pin ────────────────────────────────────────────────────────────
t('every forceable provider passes validation', () => {
  for (const p of FORCEABLE_PROVIDERS) assert.equal(validateProviderPin({ OSBORN_FORCE_PROVIDER: p }), null)
})
t('an empty pin is valid — it clears back to the auto ladder', () => {
  assert.equal(validateProviderPin({ OSBORN_FORCE_PROVIDER: '' }), null)
  assert.equal(validateProviderPin({}), null)
})
t('a provider the agent would silently ignore is rejected up front', () => {
  // The whole failure this prevents: a write that "succeeds" while the fleet
  // stays exactly where it was.
  for (const bad of ['openai', 'gpt-4', 'none', 'deepseek']) {
    assert.ok(validateProviderPin({ OSBORN_FORCE_PROVIDER: bad }), `${bad} should be rejected`)
  }
})
t('pin validation is case- and whitespace-insensitive', () => {
  assert.equal(validateProviderPin({ OSBORN_FORCE_PROVIDER: '  OpenRouter ' }), null)
})

// ── rollout reporting ───────────────────────────────────────────────────────
t('tally counts each outcome', () => {
  const tally = tallyOutcomes([{ status: 'applied' }, { status: 'applied' }, { status: 'skipped-asleep' }])
  assert.deepEqual(tally, { applied: 2, 'skipped-asleep': 1 })
})
t('a fleet with sleeping machines reads as a PARTIAL rollout', () => {
  assert.equal(isPartialRollout({ applied: 7, 'skipped-asleep': 11 }), true)
})
t('applied-on-next-start counts as received, not as a partial rollout', () => {
  // The config IS on the machine; it is simply read at boot. Warning here would
  // cry wolf on every routing write, which is always next-start by design.
  assert.equal(isPartialRollout({ 'applied-on-next-start': 18 }), false)
  assert.equal(isPartialRollout({ applied: 4, 'applied-on-next-start': 14 }), false)
  assert.equal(isPartialRollout({ 'applied-on-next-start': 17, failed: 1 }), true)
})
t('all applied is not partial; an empty run is not partial', () => {
  assert.equal(isPartialRollout({ applied: 18 }), false)
  assert.equal(isPartialRollout({}), false)
})

console.log(`\n${pass} passed${process.exitCode ? ' — FAILURES above' : ''}`)
process.exit(process.exitCode ?? 0)
