// Provider pinning + live model routing (OSBORN_FORCE_PROVIDER / OSBORN_FALLBACK_MODEL).
// Run: npx tsx agent/tests/model-routing.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Isolate from any real Claude login BEFORE importing: an empty HOME means no
// ~/.claude/.credentials.json and no persisted .oauth-token, so tier 1 is off
// unless a test deliberately turns it on.
const fakeHome = mkdtempSync(join(tmpdir(), 'osb-routing-'))
process.env.HOME = fakeHome
process.env.CLAUDE_CONFIG_DIR = join(fakeHome, '.claude')

const ROUTING_VARS = [
  'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
  'Z_AI_PERSONAL_API_KEY', 'ZAI_API_KEY', 'OPENROUTER_API_KEY',
  'OSBORN_FORCE_PROVIDER', 'OSBORN_FALLBACK_MODEL',
  'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL_FORCE',
  'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'OSBORN_DEMO_PASS',
]
const reset = () => { for (const k of ROUTING_VARS) delete process.env[k] }
reset()

const { applyAuthFallback, forcedProvider, reresolveAuthBackend, captureAuthBackend, clearAuthFallbackIfActive } =
  await import('../src/claude-auth.js')
const { fallbackModel, DEFAULT_FALLBACK_MODEL } = await import('../src/claude-llm.js')

let pass = 0
const t = (name: string, fn: () => unknown) => {
  try { fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message).split('\n')[0]); process.exitCode = 1 }
}

// ── fallbackModel(): resolved per call, not frozen at import ────────────────
t('fallbackModel defaults to the deepseek flash baseline', () => {
  reset()
  assert.equal(fallbackModel(), DEFAULT_FALLBACK_MODEL)
  assert.match(DEFAULT_FALLBACK_MODEL, /^deepseek\//)
})
t('fallbackModel honours a live OSBORN_FALLBACK_MODEL', () => {
  reset()
  assert.equal(fallbackModel({ OSBORN_FALLBACK_MODEL: 'qwen/qwen3-coder' } as NodeJS.ProcessEnv), 'qwen/qwen3-coder')
})
t('fallbackModel strips quotes and whitespace from a .env-style value', () => {
  assert.equal(fallbackModel({ OSBORN_FALLBACK_MODEL: '  "moonshotai/kimi-k2.6"  ' } as NodeJS.ProcessEnv), 'moonshotai/kimi-k2.6')
})
t('a blank override falls back to the default rather than an empty model', () => {
  assert.equal(fallbackModel({ OSBORN_FALLBACK_MODEL: '   ' } as NodeJS.ProcessEnv), DEFAULT_FALLBACK_MODEL)
})

// ── forcedProvider(): a bad value must never pin a tier ─────────────────────
t('forcedProvider is null when unset or blank', () => {
  assert.equal(forcedProvider({} as NodeJS.ProcessEnv), null)
  assert.equal(forcedProvider({ OSBORN_FORCE_PROVIDER: '  ' } as NodeJS.ProcessEnv), null)
})
t('forcedProvider accepts the four real tiers, case-insensitively', () => {
  for (const p of ['claude', 'anthropic', 'zai', 'openrouter']) {
    assert.equal(forcedProvider({ OSBORN_FORCE_PROVIDER: p.toUpperCase() } as NodeJS.ProcessEnv), p)
  }
})
t('forcedProvider ignores an unrecognised value (never pins "none")', () => {
  assert.equal(forcedProvider({ OSBORN_FORCE_PROVIDER: 'openai' } as NodeJS.ProcessEnv), null)
  assert.equal(forcedProvider({ OSBORN_FORCE_PROVIDER: 'none' } as NodeJS.ProcessEnv), null)
})

// ── the pin actually reaches a lower tier past a populated higher one ───────
t('without a pin, an Anthropic key wins over an OpenRouter key', () => {
  reset()
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-xxx'
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-yyy'
  assert.equal(applyAuthFallback(), 'anthropic')
})
t('OSBORN_FORCE_PROVIDER=openrouter reaches OpenRouter past a live Anthropic key', () => {
  reset()
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-xxx'
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-yyy'
  process.env.OSBORN_FORCE_PROVIDER = 'openrouter'
  assert.equal(applyAuthFallback(), 'openrouter')
  assert.equal(process.env.ANTHROPIC_BASE_URL, 'https://openrouter.ai/api')
  // Every slot must be mapped or an unmapped one 404s mid-session.
  for (const k of ['ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL_FORCE']) {
    assert.equal(process.env[k], DEFAULT_FALLBACK_MODEL, `${k} not pinned to the fallback model`)
  }
})
t('a live model override is picked up by the pinned OpenRouter tier', () => {
  reset()
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-yyy'
  process.env.OSBORN_FALLBACK_MODEL = 'qwen/qwen3-coder'
  assert.equal(applyAuthFallback(), 'openrouter')
  assert.equal(process.env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE, 'qwen/qwen3-coder')
})
t('the OpenRouter tier pins the context cap', () => {
  reset()
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-yyy'
  applyAuthFallback()
  assert.equal(process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '131072')
})

// ── a pin that cannot be honoured must not take the agent down ──────────────
t('a pin with no key for that tier falls through to the normal ladder', () => {
  reset()
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-xxx'
  process.env.OSBORN_FORCE_PROVIDER = 'openrouter'  // but no OPENROUTER_API_KEY
  assert.equal(applyAuthFallback(), 'anthropic')
})
t('a pin with no keys at all still reports none rather than throwing', () => {
  reset()
  process.env.OSBORN_FORCE_PROVIDER = 'zai'
  assert.equal(applyAuthFallback(), 'none')
})

// ── re-resolution after a live key change ───────────────────────────────────
t('the caller supplies the previous tier and gets it echoed back', () => {
  reset()
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-yyy'
  assert.equal(applyAuthFallback(), 'openrouter')
  assert.equal(reresolveAuthBackend(captureAuthBackend('openrouter')).before, 'openrouter')
})
t('adding an Anthropic key mid-flight re-resolves openrouter -> anthropic', () => {
  reset()
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-yyy'
  assert.equal(applyAuthFallback(), 'openrouter')
  // What a /secrets write does: snapshot, then mirror the new value into process.env.
  const before = captureAuthBackend('openrouter')
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-xxx'
  const r = reresolveAuthBackend(before)
  assert.equal(r.before, 'openrouter')
  assert.equal(r.after, 'anthropic')
  assert.equal(r.changed, true)
  // The OpenRouter redirect must be gone, or the "Anthropic" tier still talks
  // to openrouter.ai with the user's Anthropic key as a bearer token.
  assert.equal(process.env.ANTHROPIC_BASE_URL, undefined)
  assert.equal(process.env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE, undefined)
})
t('re-resolve does NOT wipe the key the operator just set', () => {
  reset()
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-yyy'
  applyAuthFallback()               // sets ANTHROPIC_API_KEY = '' for the redirect
  const snap = captureAuthBackend('openrouter')
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-fresh'
  reresolveAuthBackend(snap)
  assert.equal(process.env.ANTHROPIC_API_KEY, 'sk-ant-api03-fresh')
})
t('a same-tier model change still counts as changed (restart needed)', () => {
  reset()
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-yyy'
  assert.equal(applyAuthFallback(), 'openrouter')
  const before = captureAuthBackend('openrouter')
  process.env.OSBORN_FALLBACK_MODEL = 'moonshotai/kimi-k2.6'
  const r = reresolveAuthBackend(before)
  assert.equal(r.before, 'openrouter')
  assert.equal(r.after, 'openrouter')
  assert.equal(r.changed, true, 'same tier but a different model must still restart the subprocess')
  assert.equal(process.env.ANTHROPIC_MODEL, 'moonshotai/kimi-k2.6')
})
t('rotating a key at the SAME tier still counts as changed', () => {
  // The defect this guards: a presence-only signature reports changed=false, so
  // requestAuthRestart() never fires and the live subprocess keeps using the
  // REVOKED key — precisely what the re-resolve exists to prevent.
  reset()
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-OLD'
  assert.equal(applyAuthFallback(), 'openrouter')
  const before = captureAuthBackend('openrouter')
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-NEW'   // same tier, new credential
  const r = reresolveAuthBackend(before)
  assert.equal(r.after, 'openrouter')
  assert.equal(r.changed, true, 'a rotated key at the same tier must still restart the subprocess')
  assert.equal(process.env.ANTHROPIC_AUTH_TOKEN, 'sk-or-v1-NEW')
})
t('rotating the Anthropic key at the anthropic tier counts as changed', () => {
  reset()
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-OLD'
  assert.equal(applyAuthFallback(), 'anthropic')
  const before = captureAuthBackend('anthropic')
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-NEW'
  assert.equal(reresolveAuthBackend(before).changed, true)
})
t('a no-op re-resolve reports changed=false (no pointless restart)', () => {
  reset()
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-yyy'
  applyAuthFallback()
  const r = reresolveAuthBackend(captureAuthBackend('openrouter'))
  assert.equal(r.changed, false)
})
t('removing the Anthropic key demotes anthropic -> openrouter', () => {
  reset()
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-xxx'
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-yyy'
  assert.equal(applyAuthFallback(), 'anthropic')
  const before = captureAuthBackend('anthropic')
  delete process.env.ANTHROPIC_API_KEY   // what DELETE /secrets?key=... does
  const r = reresolveAuthBackend(before)
  assert.equal(r.after, 'openrouter')
  assert.equal(r.changed, true)
})

t('un-pinning does not strand the user\'s own Anthropic key', () => {
  // The hazard: tier 4 forces ANTHROPIC_API_KEY='' so a set key cannot bypass
  // ANTHROPIC_AUTH_TOKEN. Clearing the pin then re-resolves against that '' and
  // the user's real key is gone until reboot. In production applyRoutingChange()
  // re-hydrates from the volume store (the authoritative copy) before
  // re-resolving; this simulates that hydration.
  reset()
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-MINE'
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-central'
  process.env.OSBORN_FORCE_PROVIDER = 'openrouter'
  assert.equal(applyAuthFallback(), 'openrouter')
  assert.equal(process.env.ANTHROPIC_API_KEY, '', 'tier 4 is expected to blank it')

  const before = captureAuthBackend('openrouter')
  delete process.env.OSBORN_FORCE_PROVIDER          // un-pin
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-MINE'  // what hydrateSecretsIntoEnv() restores
  const r = reresolveAuthBackend(before)
  assert.equal(r.after, 'anthropic', 'un-pinning must hand the user back to their own key')
  assert.equal(r.changed, true)
  assert.equal(process.env.ANTHROPIC_API_KEY, 'sk-ant-api03-MINE')
  assert.equal(process.env.ANTHROPIC_BASE_URL, undefined, 'the OpenRouter redirect must be gone')
})

// ── the existing clear path must still work with the pin present ────────────
t('clearAuthFallbackIfActive still unwinds a pinned OpenRouter redirect', () => {
  reset()
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-yyy'
  process.env.OSBORN_FORCE_PROVIDER = 'openrouter'
  applyAuthFallback()
  assert.equal(clearAuthFallbackIfActive(), true)
  assert.equal(process.env.ANTHROPIC_BASE_URL, undefined)
  assert.equal(process.env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE, undefined)
})

reset()
console.log(`\n${pass} passed${process.exitCode ? ' — FAILURES above' : ''}`)
process.exit(process.exitCode ?? 0)
