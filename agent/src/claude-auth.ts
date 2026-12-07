/**
 * claude-auth.ts — Claude Code CLI OAuth flow
 *
 * Handles authentication for Claude Code in headless/cloud environments.
 * Learned from claudebox (etokarev/claude-code-docker, vutran1710/claudebox).
 *
 * Auth priority:
 *   1. CLAUDE_CODE_OAUTH_TOKEN env var (set via `claude setup-token` on local machine)
 *   2. ~/.claude/.credentials.json file (persisted on Fly.io volume)
 *   3. `claude auth status --json` CLI check
 *   4. Interactive OAuth flow via `claude setup-token` + pty
 *
 * On Linux/Docker, credentials go to ~/.claude/.credentials.json (file-based, no keyring).
 * The Fly.io volume at /workspace/.claude is symlinked to ~/.claude for persistence.
 */

import * as pty from 'node-pty'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { execSync } from 'child_process'
import { homedir } from 'os'
import { join } from 'path'
import { fallbackModel } from './claude-llm.js'
import { ZAI_CONTEXT_LENGTH, cleanEnvKey, zaiApiKey, zaiModel } from './env-key.js'

/**
 * Resolve the full path to the `claude` binary.
 * node-pty uses posix_spawnp which may not find binaries in nvm/homebrew paths.
 * Shell-based `which` resolves the full PATH including .zshrc/.bashrc additions.
 * Also checks Docker/Linux global npm paths for Fly.io/container deployments.
 */
let _cachedClaudePath: string | null = null
function resolveClaudePath(): string {
  if (_cachedClaudePath) return _cachedClaudePath

  // 1. Shell-based resolution — picks up nvm, homebrew, etc.
  try {
    const resolved = execSync('which claude', { encoding: 'utf-8', timeout: 5000 }).trim()
    if (resolved && existsSync(resolved)) {
      _cachedClaudePath = resolved
      return resolved
    }
  } catch {}

  // 2. Fallback: check common locations (macOS, Linux, Docker, nvm)
  const candidates = [
    // Linux / Docker / Fly.io (npm install -g @anthropic-ai/claude-code)
    '/usr/local/bin/claude',
    '/usr/bin/claude',
    // macOS Homebrew (Apple Silicon)
    '/opt/homebrew/bin/claude',
    // nvm (current node version — macOS/Linux)
    join(homedir(), '.nvm/versions/node', process.version, 'bin/claude'),
    // macOS Homebrew cask (Intel)
    '/usr/local/Caskroom/claude-code/latest/claude',
  ]
  for (const p of candidates) {
    if (existsSync(p)) {
      console.log(`🔑 Found claude at: ${p}`)
      _cachedClaudePath = p
      return p
    }
  }

  // 3. Try npm global bin directory (covers custom npm prefix, Docker variants)
  try {
    const npmBin = execSync('npm bin -g', { encoding: 'utf-8', timeout: 5000 }).trim()
    const npmClaudePath = join(npmBin, 'claude')
    if (existsSync(npmClaudePath)) {
      console.log(`🔑 Found claude at: ${npmClaudePath} (via npm bin -g)`)
      _cachedClaudePath = npmClaudePath
      return npmClaudePath
    }
  } catch {}

  console.warn('⚠️ Could not resolve claude binary path — falling back to "claude"')
  return 'claude' // last resort — let posix_spawnp try
}

// ─────────────────────────────────────────
// Constants
// ─────────────────────────────────────────

const CREDENTIALS_PATH = join(homedir(), '.claude', '.credentials.json')

/**
 * Strip ALL ANSI escape sequences from a string — CSI (including private
 * prefixes like `?`), OSC (both BEL and ST terminators), and lone ESC bytes.
 *
 * This is a superset of the common `/\x1B\[[0-9;]*[A-Za-z]/g` pattern, which
 * misses private-prefix modes like `\x1B[?2026h` and string terminators like
 * `\x1B\\`. Claude's Ink UI uses these extensively and they leak into error
 * messages and URLs when we only strip the basic CSI form.
 */
/**
 * Redact Claude tokens (sk-ant-oat01-…, sk-ant-api…) from CLI output before it
 * is logged or forwarded — `claude setup-token` prints the token to the pty.
 */
export function redactClaudeTokens(text: string): string {
  return text.replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-[REDACTED]')
}

function stripAnsi(text: string): string {
  return text
    // Full CSI: ESC [ <intermediates 0x20–0x3F> <final 0x40–0x7E>
    .replace(/\x1B\[[\x20-\x3F]*[\x40-\x7E]/g, '')
    // OSC terminated by BEL (0x07) — ESC ] <content> BEL
    .replace(/\x1B\][^\x07]*\x07/g, '')
    // OSC terminated by ST (ESC \) — ESC ] <content> ESC \
    .replace(/\x1B\][^\x1B]*\x1B\\/g, '')
    // Any remaining lone ESC bytes (e.g. ESC \ string terminator used standalone)
    .replace(/\x1B/g, '')
}

// URL matching: strip all whitespace first (like claudebox), then match
// Handles Ink UI wrapping URLs across multiple lines
const URL_REGEX = /https:\/\/claude\.(com|ai)\/cai\/oauth\/authorize[^\s]*/

// Matches successful login/token creation
const SUCCESS_PATTERN = /Long-lived authentication token created|Login successful|Logged in as|Successfully authenticated|auth.*success/i

// How long to wait for auth before timing out (5 minutes)
const AUTH_TIMEOUT_MS = 5 * 60 * 1000

// ─────────────────────────────────────────
// Types
// ─────────────────────────────────────────

export interface ClaudeAuthCallbacks {
  onUrl: (url: string) => void
  onWaitingForCode: () => void
  onComplete: () => void
  onError: (message: string) => void
  onOutput?: (text: string) => void
}

export interface ClaudeAuthHandle {
  submitCode: (code: string) => void
}

// ─────────────────────────────────────────
// Auth Check
// ─────────────────────────────────────────

/**
 * Check if CLAUDE_CODE_OAUTH_TOKEN env var is set (highest priority).
 * This is the recommended approach for cloud deployments.
 * Token generated via `claude setup-token` on local machine.
 */
function hasOAuthTokenEnv(): boolean {
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN
  // A token the server has rejected is not a login: report signed out so the
  // fallback tier or the sign-in flow takes over instead of a silent dead end.
  return !!token && token !== revokedOAuthToken
}

/** The env token the last probe saw rejected (kept in memory only, never logged). */
let revokedOAuthToken: string | null = null

/**
 * Ask Anthropic whether CLAUDE_CODE_OAUTH_TOKEN really answers. Only a 401 is a
 * verdict of 'revoked'; anything ambiguous (network error, 5xx, 403, 400) returns
 * null and leaves the token trusted, so a blip never signs a user out. A token
 * that works again (re-signed in, same value) clears an earlier verdict.
 */
export async function verifyClaudeOAuthToken(
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = 8000,
): Promise<'ok' | 'revoked' | null> {
  const token = cleanEnvKey(env.CLAUDE_CODE_OAUTH_TOKEN)
  if (!token) return null
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'oauth-2025-04-20',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5',
        max_tokens: 1,
        messages: [{ role: 'user', content: 'hi' }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (r.status === 401) {
      revokedOAuthToken = token
      return 'revoked'
    }
    if (classifyProbeStatus(r.status) === 'ok') {
      if (revokedOAuthToken === token) revokedOAuthToken = null
      return 'ok'
    }
    return null
  } catch {
    return null
  }
}

/** Test hook: forget a stored revoked-token verdict. */
export function resetClaudeOAuthVerdict(): void {
  revokedOAuthToken = null
}

/**
 * Check if credentials file exists with a valid access token.
 * On Linux/Docker, Claude Code stores OAuth creds at ~/.claude/.credentials.json
 */
export function isClaudeAuthenticated(): boolean {
  // Env var takes highest priority
  if (hasOAuthTokenEnv()) return true

  if (!existsSync(CREDENTIALS_PATH)) return false

  try {
    const raw = readFileSync(CREDENTIALS_PATH, 'utf-8')
    const creds = JSON.parse(raw)
    const oauth = creds?.claudeAiOauth

    if (!oauth?.accessToken) return false

    // Check expiry with 60s buffer
    if (oauth.expiresAt && Date.now() > oauth.expiresAt - 60_000) {
      console.log('⚠️  Claude credentials exist but access token is expired')
      return false
    }

    return true
  } catch (err) {
    console.warn('⚠️  Failed to read Claude credentials:', err)
    return false
  }
}

// ─────────────────────────────────────────
// OpenRouter Fallback Tier (additive onboarding tier 3)
// ─────────────────────────────────────────

/**
 * Tracks whether applyAuthFallback() itself set the OpenRouter redirect env
 * vars. Only when true does the auth `onComplete` upgrade guard clear them —
 * so a user-supplied ANTHROPIC_BASE_URL (their own gateway) is never touched.
 */
let fallbackTierActive = false

/**
 * Pre-fallback values of the model env vars applyAuthFallback() overwrites, so
 * clearAuthFallbackIfActive() can RESTORE an operator-set value instead of
 * deleting it. `undefined` means "was unset". Captured once, on the first
 * activation (a second applyAuthFallback() must not snapshot its own values).
 */
const RESTORABLE_MODEL_VARS = ['ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS'] as const
let preFallbackModelEnv: Record<string, string | undefined> | null = null
function snapshotModelEnv(): void {
  if (fallbackTierActive || preFallbackModelEnv) return
  preFallbackModelEnv = {}
  for (const k of RESTORABLE_MODEL_VARS) preFallbackModelEnv[k] = process.env[k]
}
function restoreModelEnv(): void {
  for (const k of RESTORABLE_MODEL_VARS) {
    const v = preFallbackModelEnv ? preFallbackModelEnv[k] : undefined
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  preFallbackModelEnv = null
}

/**
 * Set when the OAuth onComplete path cleared an active fallback, so a caller that
 * awaited the flow (claude_auth_start) still learns a restart is needed even
 * though its own clearAuthFallbackIfActive() then finds nothing to clear.
 */
let fallbackClearedByLogin = false
export function consumeFallbackClearedByLogin(): boolean {
  const v = fallbackClearedByLogin
  fallbackClearedByLogin = false
  return v
}

export { cleanEnvKey }

/** Env vars that give the agent a working model backend without a Claude login. */
export const FALLBACK_MODEL_KEY_VARS = [
  'ANTHROPIC_API_KEY',
  'Z_AI_PERSONAL_API_KEY',
  'ZAI_API_KEY',
  'OPENROUTER_API_KEY',
] as const

/**
 * True when any fallback model key (Anthropic API key, z.ai, OpenRouter) has a
 * non-empty value after trimming and quote-stripping.
 */
export function hasFallbackModelKey(env: NodeJS.ProcessEnv = process.env): boolean {
  return FALLBACK_MODEL_KEY_VARS.some((name) => cleanEnvKey(env[name]) !== '')
}

/**
 * Pure decision for ensureClaudeAuth(): skip the blocking interactive OAuth when
 * Claude is not authenticated but a fallback key exists — the session starts
 * immediately on the fallback tier and Claude sign-in is offered as an optional
 * upgrade. OSBORN_FORCE_CLAUDE_LOGIN=1 restores the old blocking behaviour.
 */
export function shouldSkipBlockingOAuth(env: NodeJS.ProcessEnv, authed: boolean): boolean {
  if (authed) return false
  if (env.OSBORN_FORCE_CLAUDE_LOGIN === '1') return false
  return hasFallbackModelKey(env)
}

/**
 * Pure decision for ensureClaudeAuth()'s in-flight branch (#71): should a new
 * join wait on an OAuth flow that is already running? Only when the user
 * explicitly asked to sign in (force) or there is no fallback model to run on.
 * A fallback-key machine re-entering /chat must not be blocked by the optional
 * sign-in it opened earlier.
 */
export function inFlightAuthBlocksJoin(env: NodeJS.ProcessEnv, force = false): boolean {
  if (force) return true
  return !shouldSkipBlockingOAuth(env, false)
}

/**
 * Additive onboarding tier resolution. Runs AFTER ensureClaudeAuth() and BEFORE
 * session creation. Resolves which auth backend the agent will use, in order
 * (Claude → ANTHROPIC_API_KEY → z.ai → OpenRouter):
 *
 *   Tier 1 — real Claude login active (expiry-aware): use it, no-op.
 *   Tier 2 — user's own ANTHROPIC_API_KEY is set: use it, no-op.
 *   Tier 3 — house demo pass, Z_AI_PERSONAL_API_KEY (or ZAI_API_KEY): redirect
 *            the SDK to z.ai's Anthropic-compatible endpoint (GLM model).
 *   Tier 4 — central OPENROUTER_API_KEY present: redirect the SDK to
 *            OpenRouter's native Anthropic-Messages endpoint via env vars and
 *            point every model slot at FALLBACK_MODEL. Proven end-to-end
 *            env-var-only (no proxy) — the Claude Code tool loop completes.
 *   Tier 4 fail — no fallback key at all: warn and no-op (do NOT throw; the
 *            SDK may still find creds we didn't detect).
 *
 * Key values are trimmed and quote-stripped (cleanEnvKey) — a stray trailing
 * space in a secret would otherwise be sent verbatim as the bearer token.
 *
 * Env vars MUST be set here, before the first query() spawn — the SDK
 * subprocess inherits process.env at spawn time and reads auth/model config
 * once at cold start.
 */
export function applyAuthFallback(): ActiveProvider {
  // OSBORN_FORCE_PROVIDER pins the tier instead of taking the first that has a
  // key. The ladder alone cannot express "use OpenRouter" while a Claude login
  // or an Anthropic key is still present — the only way to reach a lower tier
  // would be to delete the credentials above it, which is destructive and not
  // what an operator flipping providers from the dashboard means.
  //
  // A pin that cannot be honoured (no key for that tier) falls through to the
  // normal ladder rather than leaving the agent with no backend at all: a typo
  // in a dashboard field must not take voice down. The pinned pass mutates no
  // env when it fails, because every tier sets its vars only after it matches.
  const forced = forcedProvider()
  if (forced !== null) {
    const pinned = resolveTiers(forced)
    if (pinned !== 'none') return pinned
    console.warn(`[auth-fallback] OSBORN_FORCE_PROVIDER=${forced} has no usable key — falling back to the normal ladder`)
  }
  return resolveTiers(null)
}

/**
 * The tier ladder. `forced` null = first tier with a key wins (original
 * behaviour); otherwise only that tier may match.
 */
function resolveTiers(forced: ActiveProvider | null): ActiveProvider {
  const allow = (tier: ActiveProvider) => forced === null || forced === tier

  // Tier 1: real Claude login (expiry-aware — NOT hasOAuthTokenEnv, which
  // would treat an expired token as active and let the SDK fail downstream).
  if (allow('claude') && isClaudeAuthenticated()) {
    return 'claude'
  }

  // Tier 2: user's own Anthropic key.
  const anthropicKey = cleanEnvKey(process.env.ANTHROPIC_API_KEY)
  if (allow('anthropic') && anthropicKey !== '') {
    process.env.ANTHROPIC_API_KEY = anthropicKey
    return 'anthropic'
  }

  // Tier 3: HOUSE DEMO PASS - z.ai GLM coding subscription (flat/shared, not
  // pay-per-use). Cline/opencode-style: unauthenticated demo users ride the
  // house pass instead of raw API billing. The z.ai Anthropic-compatible
  // endpoint (api.z.ai/api/anthropic) speaks native Messages - verified live
  // 2026-10-24 (glm-4.7 returned a real response). Defaults moved to glm-5.3 /
  // glm-5.3-flash 2026-11-10: the GLM Coding Plan now only lists GLM-5.3 and
  // GLM-5.3-Flash (docs.z.ai/devpack/overview; glm-4.7 is silently routed to
  // 5.3-Flash). Precedence: Z_AI_PERSONAL_API_KEY, then ZAI_API_KEY.
  const zaiKey = zaiApiKey()
  if (allow('zai') && zaiKey !== '') {
    snapshotModelEnv()
    // Native Anthropic-Messages endpoint - no local translation proxy needed.
    process.env.ANTHROPIC_BASE_URL = process.env.OSBORN_DEMO_BASE_URL || 'https://api.z.ai/api/anthropic'
    process.env.ANTHROPIC_AUTH_TOKEN = zaiKey
    process.env.ANTHROPIC_API_KEY = '' // required - a set key bypasses AUTH_TOKEN
    const demoModel = zaiModel()
    const demoFastModel = process.env.OSBORN_DEMO_FAST_MODEL || 'glm-5.3-flash'
    process.env.ANTHROPIC_MODEL = demoModel
    process.env.ANTHROPIC_SMALL_FAST_MODEL = demoFastModel
    process.env.CLAUDE_CODE_SUBAGENT_MODEL = demoModel
    process.env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE = demoModel
    // GLM-5.3 and GLM-5.3-Flash expose a 1M-token window (docs.z.ai/guides/llm/glm-5.3,
    // verified 2026-11-10); pins the CLI's context-cap handling.
    process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = process.env.OSBORN_DEMO_MAX_CONTEXT || String(ZAI_CONTEXT_LENGTH)
    // Signal for the fast brain (pipeline-fastbrain reads this per call) so the
    // WHOLE model layer - main agent AND fast brain - rides the same pass.
    process.env.OSBORN_DEMO_PASS = 'zai'
    fallbackTierActive = true
    console.log(`[auth-fallback] using house demo pass (z.ai), model=${demoModel}, fast=${demoFastModel}`)
    return 'zai'
  }

  // Tier 4: central OpenRouter key (pay-per-use fallback of the fallback).
  const openRouterKey = cleanEnvKey(process.env.OPENROUTER_API_KEY)
  if (allow('openrouter') && openRouterKey !== '') {
    // Resolved per call, not frozen at import: a dashboard model change lands on
    // the next re-resolve (see fallbackModel()).
    const orModel = fallbackModel()
    snapshotModelEnv()
    // Native Anthropic-Messages endpoint — no local translation proxy needed.
    process.env.ANTHROPIC_BASE_URL = 'https://openrouter.ai/api'
    // Injected as raw `Authorization: Bearer <token>` by the SDK.
    process.env.ANTHROPIC_AUTH_TOKEN = openRouterKey
    // Empty string is REQUIRED — a set ANTHROPIC_API_KEY triggers the SDK's
    // key-validation fallback and bypasses ANTHROPIC_AUTH_TOKEN.
    process.env.ANTHROPIC_API_KEY = ''
    // Point EVERY model slot at the fallback model. An unmapped slot 404s —
    // Claude Code makes separate background/small-fast + sub-agent calls.
    process.env.ANTHROPIC_MODEL = orModel
    process.env.ANTHROPIC_SMALL_FAST_MODEL = orModel
    process.env.CLAUDE_CODE_SUBAGENT_MODEL = orModel
    // CLAUDE_CODE_SUBAGENT_MODEL only sets the DEFAULT sub-agent slot. Our named
    // sub-agents (researcher/reasoner/writer/tester/planner/reviewer in
    // NAMED_AGENTS) each pin an explicit `model` field (sonnet/opus) which
    // OVERRIDES that default — on a no-Claude machine those aliases resolve to
    // real Anthropic model IDs and 404/fail against OpenRouter. FORCE is the only
    // var that overrides a per-agent model field, pinning EVERY sub-agent to
    // FALLBACK_MODEL. (Evidence: the Claude Code CLI binary logs "Workflow agent
    // model ... ignored: CLAUDE_CODE_SUBAGENT_MODEL_FORCE is set" when set.)
    process.env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE = orModel
    // Silence the unrecognized-model 200k context cap for kimi-k2.
    process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = '131072'
    fallbackTierActive = true
    console.log(`[auth-fallback] using central OpenRouter tier, model=${orModel}`)
    return 'openrouter'
  }

  // A user's own Anthropic-compatible gateway (ANTHROPIC_AUTH_TOKEN + their own
  // ANTHROPIC_BASE_URL) is left untouched above and still answers — label it as
  // their own (anthropic) rather than a dead end.
  if (allow('anthropic') && cleanEnvKey(process.env.ANTHROPIC_AUTH_TOKEN) !== '') {
    return 'anthropic'
  }

  // Under a pin this is "that tier has no key", not "the machine is broken" —
  // applyAuthFallback() retries the full ladder and warns there.
  if (forced !== null) return 'none'

  // Tier 4 fail: no fallback key at all — do NOT throw.
  console.warn('[auth-fallback] no Claude login, no ANTHROPIC_API_KEY, no Z_AI key, and no OPENROUTER_API_KEY — agent may be unauthenticated')
  return 'none'
}

/**
 * The model backend the agent is actually answering on, as returned by
 * applyAuthFallback() (single source of truth — the tier is known at decision
 * time). Drives agent_ready.provider so the model badge names what is really
 * answering instead of the old hardcoded 'claude' (issue #87).
 */
export type ActiveProvider = 'claude' | 'anthropic' | 'zai' | 'openrouter' | 'none'

/** One fallback key's self-test result, as served on GET /health. */
export interface KeyHealthEntry {
  provider: string
  status: 'ok' | 'failed' | 'expired'
}

/**
 * A /v1/messages probe's HTTP status → key-health verdict, or null when the
 * outcome is ambiguous: only a DEFINITIVE credential/billing failure earns a
 * negative verdict, because a transient blip must never fabricate "No working
 * model". 403 is deliberately ambiguous — a WAF/edge block or gateway throttle in
 * front of api.z.ai or openrouter.ai answers 403 for a perfectly good key.
 */
export function classifyProbeStatus(httpStatus: number): 'ok' | 'failed' | 'expired' | null {
  if (httpStatus >= 200 && httpStatus < 300) return 'ok'
  if (httpStatus === 429) return 'ok'
  if (httpStatus === 401) return 'expired'
  if (httpStatus === 402) return 'failed'
  return null
}

/**
 * Fire ONE minimal request against the ACTIVE provider endpoint to confirm the
 * configured key can really answer (#87, gap 5) — applyAuthFallback() picks a tier
 * on key PRESENCE, which is not validity. Reads the env that function just set, so
 * it tests exactly what query() will use; every fallback tier speaks native
 * Anthropic Messages, so one request shape covers them. Returns null when there
 * was nothing to test or the outcome was ambiguous — never a fabricated failure.
 */
export async function probeActiveProviderKey(
  provider: string,
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = 8000,
): Promise<KeyHealthEntry | null> {
  const base = (cleanEnvKey(env.ANTHROPIC_BASE_URL) || 'https://api.anthropic.com').replace(/\/$/, '')
  const authToken = cleanEnvKey(env.ANTHROPIC_AUTH_TOKEN)
  const apiKey = cleanEnvKey(env.ANTHROPIC_API_KEY)
  // Nothing to test — no credential configured for the active endpoint.
  if (!authToken && !apiKey) return null

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'anthropic-version': '2023-06-01',
  }
  // Fallback redirects (z.ai / OpenRouter) authenticate with a bearer AUTH_TOKEN;
  // a user's own Anthropic key uses x-api-key. applyAuthFallback sets exactly one.
  if (authToken) headers['authorization'] = `Bearer ${authToken}`
  else headers['x-api-key'] = apiKey

  const body = JSON.stringify({
    model: cleanEnvKey(env.ANTHROPIC_MODEL),
    max_tokens: 1,
    messages: [{ role: 'user', content: 'hi' }],
  })
  try {
    const r = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    })
    const verdict = classifyProbeStatus(r.status)
    return verdict ? { provider, status: verdict } : null
  } catch {
    // Network error / timeout — ambiguous, never a fabricated verdict.
    return null
  }
}

/** Tiers OSBORN_FORCE_PROVIDER may pin. 'none' is not selectable. */
const FORCEABLE_PROVIDERS: ActiveProvider[] = ['claude', 'anthropic', 'zai', 'openrouter']

/**
 * The tier pinned by OSBORN_FORCE_PROVIDER, or null for the normal ladder.
 * Unset, blank or unrecognised all mean null — a bad value must never be able
 * to pin the agent onto a tier that does not exist.
 */
export function forcedProvider(env: NodeJS.ProcessEnv = process.env): ActiveProvider | null {
  const raw = cleanEnvKey(env.OSBORN_FORCE_PROVIDER).toLowerCase()
  if (raw === '') return null
  const hit = FORCEABLE_PROVIDERS.find((p) => p === raw)
  if (!hit) {
    console.warn(`[auth-fallback] ignoring unrecognised OSBORN_FORCE_PROVIDER=${raw} (expected one of ${FORCEABLE_PROVIDERS.join('|')})`)
    return null
  }
  return hit
}

/**
 * Re-resolve the auth backend after a live credential or routing change (a
 * /secrets write from the admin dashboard).
 *
 * Why this exists: applyAuthFallback() ran ONCE at bootstrap, so rotating a key
 * mid-flight changed the key but not the tier, base URL or model slots — the
 * agent kept talking to whatever provider it booted on. Writing a new
 * OPENROUTER_API_KEY looked like it worked and did nothing.
 *
 * Any redirect this module installed is undone first so the ladder is evaluated
 * from the real credentials, NOT from a previous tier's leftovers.
 *
 * The caller passes a snapshot taken by captureAuthBackend() BEFORE it wrote the
 * new values. That ordering is load-bearing: at a tier with no redirect (a plain
 * ANTHROPIC_API_KEY), the key itself is the only record of the backend, so a
 * snapshot taken afterwards already contains the NEW key and a rotation would
 * read as "no change" — leaving the live subprocess on the revoked one.
 *
 * Returns the tier before and after; `changed` tells the caller whether live
 * sessions need requestAuthRestart() to pick the new backend up.
 */
export function captureAuthBackend(provider: ActiveProvider): AuthBackendSnapshot {
  return { provider, signature: backendSignature() }
}

/** The backend as it stood BEFORE a write. See captureAuthBackend. */
export interface AuthBackendSnapshot { provider: ActiveProvider; signature: string }

export function reresolveAuthBackend(before: AuthBackendSnapshot): { before: ActiveProvider; after: ActiveProvider; changed: boolean } {
  // Same unwind as a real Claude sign-in, minus the ANTHROPIC_API_KEY delete:
  // on this path that key may be the one the operator just set.
  clearAuthFallbackIfActive({ keepApiKey: true })
  const after = applyAuthFallback()
  const changed = after !== before.provider || backendSignature() !== before.signature
  console.log(`[auth-fallback] re-resolved after a live change: ${before.provider} -> ${after}${changed ? ' (restart needed)' : ' (no change)'}`)
  return { before: before.provider, after, changed }
}

/**
 * Everything a spawned SDK subprocess reads at cold start. Compared before and
 * after a re-resolve so a same-tier change (e.g. only the OpenRouter model
 * moved) still counts as changed and triggers the restart.
 */
function backendSignature(): string {
  return [
    process.env.ANTHROPIC_BASE_URL ?? '',
    process.env.ANTHROPIC_MODEL ?? '',
    process.env.ANTHROPIC_SMALL_FAST_MODEL ?? '',
    process.env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE ?? '',
    process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS ?? '',
    // The credential VALUES, not merely whether one is present. Rotating a key
    // without changing tier (a new OPENROUTER_API_KEY while still on OpenRouter,
    // or a replacement ANTHROPIC_API_KEY) leaves presence identical, so a
    // presence-only signature reports changed=false, skips requestAuthRestart()
    // and leaves the live subprocess using the REVOKED key — the exact failure
    // this re-resolve exists to prevent.
    //
    // This string is built, compared and dropped inside this function's caller.
    // It is never logged, returned or serialised; keep it that way.
    process.env.ANTHROPIC_AUTH_TOKEN ?? '',
    process.env.ANTHROPIC_API_KEY ?? '',
  ].join('|')
}

/**
 * Clear the fallback redirect (z.ai house pass or OpenRouter) — but ONLY if
 * applyAuthFallback() set it. Called from the auth onComplete path so a user who later finishes real
 * Claude login mid-session (or on the next cold start) is not stuck routing to
 * the fallback. A user-supplied ANTHROPIC_BASE_URL is left untouched.
 *
 * Returns true iff a fallback was active and has now been cleared — callers use
 * this to decide whether a running session needs a (deferred) restart.
 *
 * `keepApiKey` is for the live re-resolve path (reresolveAuthBackend), where the
 * ANTHROPIC_API_KEY currently in process.env may be the one an operator just
 * wrote rather than the '' this module forced for a redirect. Everywhere else
 * the default stands: a real Claude sign-in wants it gone.
 */
export function clearAuthFallbackIfActive(opts: { keepApiKey?: boolean } = {}): boolean {
  if (!fallbackTierActive) return false
  delete process.env.ANTHROPIC_BASE_URL
  delete process.env.ANTHROPIC_AUTH_TOKEN
  // Model-slot overrides both tiers (z.ai + OpenRouter) set — restore the
  // pre-fallback values (or unset) so the real Claude session isn't pinned onto
  // glm-5.3 / FALLBACK_MODEL and the fallback's context cap.
  restoreModelEnv()
  // Was forced to '' for the OpenRouter redirect; unset so the real OAuth
  // token path (CLAUDE_CODE_OAUTH_TOKEN) is used cleanly.
  if (!opts.keepApiKey) delete process.env.ANTHROPIC_API_KEY
  // Clear the sub-agent model pins too — otherwise a later real-Claude login
  // leaves every named sub-agent forced onto FALLBACK_MODEL. FORCE especially
  // must be unset so the per-agent sonnet/opus fields take effect again.
  delete process.env.CLAUDE_CODE_SUBAGENT_MODEL
  delete process.env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE
  // Demo-pass signal - without this a post-login fast brain would keep routing
  // to the house z.ai pass instead of the user's own pay-per-use providers.
  delete process.env.OSBORN_DEMO_PASS
  fallbackTierActive = false
  console.log(opts.keepApiKey
    ? '[auth-fallback] cleared fallback redirect for a live re-resolve'
    : '[auth-fallback] real Claude login completed — cleared fallback redirect')
  return true
}

/**
 * Check auth via `claude auth status` (most reliable).
 * Uses resolved path to avoid posix_spawnp PATH issues.
 */
export async function checkClaudeAuthStatus(): Promise<boolean> {
  try {
    const claudePath = resolveClaudePath()
    console.log(`🔑 Checking auth via: ${claudePath} auth status`)
    const output = execSync(`"${claudePath}" auth status`, {
      encoding: 'utf-8',
      timeout: 10_000,
      env: { ...process.env },
    })
    if (output.includes('"loggedIn": true') || output.includes('"loggedIn":true')) {
      return true
    }
    return /logged in|authenticated|active/i.test(output)
  } catch {
    return false
  }
}

// ─────────────────────────────────────────
// URL Extraction (claudebox pattern)
// ─────────────────────────────────────────

/**
 * Extract OAuth URL from CLI output.
 *
 * Strips ALL whitespace first (like vutran1710/claudebox) to handle Ink UI
 * wrapping the URL across multiple lines. Cleans trailing junk the Ink UI
 * appends (e.g. "Pastecodehereifprompted") and any stray ESC bytes.
 *
 * Note on redirect_uri: we used to strip it hoping claude.ai would fall back
 * to an in-page code display, but claude.ai REQUIRES redirect_uri and returns
 * "Invalid OAuth Request: Missing redirect_uri parameter" when it's missing.
 * The pinned Claude Code client ID (9d1c250a-e61b-44d9-88ed-5944d1962f5e)
 * only has http://localhost:<port>/callback URIs in its whitelist, so we
 * can't rewrite to a public callback either — it would be rejected.
 *
 * Actual flow that works: keep the localhost redirect AS-IS. User clicks the
 * URL on any device, authorizes. claude.ai 302s the browser to the localhost
 * URL (which is unreachable). The browser shows "connection refused" but
 * leaves the full URL in the address bar — including ?code=XXX&state=YYY.
 * The user copies the `code` value from the address bar and pastes it into
 * the modal. This is ugly on mobile but it's the only flow the server
 * accepts.
 */
function extractOAuthUrl(text: string): string | null {
  // Replace ALL ANSI control sequences with a NUL sentinel. NUL (not a
  // space) because we strip all whitespace next to unwrap URLs that Ink
  // split across terminal lines — a space would vanish and text on either
  // side of a control sequence would fuse into the URL. NUL survives the
  // strip and acts as a hard boundary the tail-cut below can detect.
  //
  // Uses the same patterns as stripAnsi() but replaces with SENTINEL
  // instead of '' so boundaries are preserved.
  const SENTINEL = '\x00'
  const noAnsi = text
    .replace(/\x1B\[[\x20-\x3F]*[\x40-\x7E]/g, SENTINEL)  // Full CSI (incl. private-prefix ?/</>/=)
    .replace(/\x1B\][^\x07]*\x07/g, SENTINEL)              // OSC terminated by BEL
    .replace(/\x1B\][^\x1B]*\x1B\\/g, SENTINEL)            // OSC terminated by ST (ESC \)
    .replace(/\x1B/g, SENTINEL)                             // Lone ESC bytes
  // Strip all whitespace (claudebox pattern: strings.Join(strings.Fields(pane), ""))
  // to unwrap URLs split across terminal lines. NUL sentinels survive.
  const stripped = noAnsi.replace(/\s+/g, '')

  const match = stripped.match(URL_REGEX)
  if (!match) return null

  let url = match[0]

  // Cut at the first NUL sentinel — that marks where an ANSI control code
  // USED to be, which is a reliable boundary between the URL and adjacent
  // terminal output that got fused by the whitespace strip.
  const sentinelCut = url.indexOf(SENTINEL)
  if (sentinelCut > 0) url = url.substring(0, sentinelCut)

  // Cut at the first `paste` (case-insensitive) — Ink always appends a
  // "Paste code here if prompted" input box after the URL, and any case
  // variant of it is junk. None of Claude's query-param values begin
  // with "paste" so this is safe.
  const pasteCut = url.toLowerCase().indexOf('paste')
  if (pasteCut > 0) url = url.substring(0, pasteCut)

  // Defensive: cut at any byte outside the URL-valid character set. OAuth
  // URLs use letters, digits, `%`, and URL-safe punctuation only.
  const tailCut = url.search(/[^A-Za-z0-9%._~:/?#\[\]@!$&'()*+,;=\-]/)
  if (tailCut > 0) url = url.substring(0, tailCut)

  return url
}

// ─────────────────────────────────────────
// Auth Flow
// ─────────────────────────────────────────

/**
 * Run the Claude CLI OAuth flow via `claude setup-token` in a pseudo-terminal.
 *
 * setup-token provides the Ink UI with a "Paste code here if prompted >" input.
 * Unlike `auth login` which ignores pty stdin, setup-token accepts typed input.
 *
 * Code is written in chunks to simulate real typing (Ink reads raw keypresses).
 */
export function runClaudeAuthFlow(callbacks: ClaudeAuthCallbacks): { handle: ClaudeAuthHandle; done: Promise<void> } {
  let procRef: ReturnType<typeof pty.spawn> | null = null

  const handle: ClaudeAuthHandle = {
    submitCode: (code: string) => {
      if (procRef) {
        let trimmed = code.trim()
        // User may paste the full callback URL instead of just the code:
        //   http://localhost:38719/callback?code=ZIgFd5nApQMR7...&state=TSLp6...
        // Extract the bare `code` value so the CLI accepts it.
        if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
          try {
            const u = new URL(trimmed)
            const extracted = u.searchParams.get('code')
            if (extracted) {
              console.log(`🔑 Extracted code from pasted callback URL (${extracted.length} chars)`)
              trimmed = extracted
            }
          } catch {
            // Not a valid URL, use as-is
          }
        }
        console.log(`🔑 Submitting auth code to Claude CLI (${trimmed.length} chars)`)
        // Ink reads raw keypresses. Write in chunks to simulate typing.
        const CHUNK_SIZE = 10
        let offset = 0
        const writeChunk = () => {
          if (!procRef || offset >= trimmed.length) {
            if (procRef) {
              console.log('🔑 Auth code fully written, sending Enter')
              procRef.write('\r')
            }
            return
          }
          procRef.write(trimmed.slice(offset, offset + CHUNK_SIZE))
          offset += CHUNK_SIZE
          setTimeout(writeChunk, 50)
        }
        writeChunk()
      } else {
        console.error('❌ Cannot submit code — Claude CLI process not running')
      }
    },
  }

  const done = new Promise<void>((resolve, reject) => {
    const claudePath = resolveClaudePath()
    console.log(`🔑 Starting Claude Code authentication flow: ${claudePath} setup-token`)

    const proc = pty.spawn(claudePath, ['setup-token'], {
      name: 'xterm-color',
      cols: 500,  // Wide to prevent Ink URL wrapping
      rows: 30,
      cwd: homedir(),
      env: { ...process.env, TERM: 'xterm-color' },
    })
    procRef = proc

    let fullBuffer = ''  // Accumulates ALL output for URL extraction
    let recentBuffer = '' // Recent output for pattern matching
    let urlSent = false
    let codeSolicited = false
    let completed = false

    const timeout = setTimeout(() => {
      if (!completed) {
        proc.kill()
        procRef = null
        const msg = 'Claude authentication timed out after 5 minutes'
        console.error('❌', msg)
        callbacks.onError(msg)
        reject(new Error(msg))
      }
    }, AUTH_TIMEOUT_MS)

    proc.onData((data: string) => {
      const clean = stripAnsi(data)
                        .replace(/\x1B\][^\x07]*\x07/g, '')
      fullBuffer += clean
      recentBuffer += clean

      // Debug log (truncated)
      const logLine = clean.trim()
      // Redact BEFORE truncating so a token can't survive as a cut-off prefix.
      if (logLine) console.log(`🔑 [claude-cli] ${redactClaudeTokens(logLine).substring(0, 200)}`)

      callbacks.onOutput?.(data)

      // Extract OAuth URL from accumulated output (claudebox whitespace-strip pattern)
      if (!urlSent) {
        const url = extractOAuthUrl(fullBuffer)
        if (url && url.length > 100) {  // Valid URLs are >100 chars
          console.log(`🔗 Claude auth URL captured (${url.length} chars)`)
          urlSent = true
          callbacks.onUrl(url)
          recentBuffer = ''
        }
      }

      // Detect code prompt
      if (urlSent && !codeSolicited && /paste|enter.*code|Paste code/i.test(recentBuffer)) {
        codeSolicited = true
        console.log('🔑 Claude CLI waiting for auth code')
        callbacks.onWaitingForCode()
        recentBuffer = ''
      }

      // Detect the OAuth token in output (sk-ant-oat01-...)
      // setup-token prints it AFTER "created successfully!" — we must NOT kill before capturing it
      const tokenMatch = fullBuffer.match(/sk-ant-oat01-[A-Za-z0-9_-]+/)
      if (tokenMatch && !completed) {
        completed = true
        clearTimeout(timeout)
        const token = tokenMatch[0]
        console.log(`✅ OAuth token captured (${token.length} chars)`)

        // Set as env var so Claude Agent SDK picks it up immediately
        process.env.CLAUDE_CODE_OAUTH_TOKEN = token

        // Persist to volume for future restarts
        try {
          const tokenDir = join(homedir(), '.claude')
          mkdirSync(tokenDir, { recursive: true })
          // Write as credentials file
          writeFileSync(CREDENTIALS_PATH, JSON.stringify({
            claudeAiOauth: { accessToken: token }
          }), { mode: 0o600 })
          // Also write token to a simple file for easy env var restore on restart
          writeFileSync(join(tokenDir, '.oauth-token'), token, { mode: 0o600 })
          console.log('✅ Token persisted to volume')
        } catch (err) {
          console.warn('⚠️ Failed to persist token to file:', err)
        }

        procRef = null
        callbacks.onComplete()
        proc.kill()
        resolve()
      }

      // Detect errors
      if (/OAuth error|Invalid code|expired/i.test(recentBuffer)) {
        const errMsg = redactClaudeTokens(stripAnsi(recentBuffer).trim()).substring(0, 200)
        console.log('⚠️ Claude auth error:', errMsg)
        callbacks.onError(errMsg)
        recentBuffer = ''
      }

      // Keep recentBuffer from growing unbounded
      if (recentBuffer.length > 5000) recentBuffer = recentBuffer.slice(-2000)
    })

    proc.onExit(({ exitCode }: { exitCode: number }) => {
      clearTimeout(timeout)
      procRef = null
      if (!completed) {
        const msg = `Claude CLI exited with code ${exitCode} before auth completed`
        console.error('❌', msg)
        callbacks.onError(msg)
        reject(new Error(msg))
      }
    })
  })

  return { handle, done }
}

// ─────────────────────────────────────────
// Startup Gate
// ─────────────────────────────────────────

// Module-level state: tracks the in-flight auth flow (if any) so that
// concurrent callers from e.g. fast LiveKit reconnects don't each spawn
// their own `claude setup-token` pty. Every call after the first returns
// the SAME submitCode handle and done promise, and the SAME URL is
// replayed to the new sendToFrontend callback.
interface InFlightAuth {
  submitCode: (code: string) => void
  done: Promise<void>
  lastUrl: string | null
  lastStatus: 'waiting' | 'waiting_code' | null
  subscribers: Array<(type: string, payload: unknown) => void>
}
let inFlightAuth: InFlightAuth | null = null

/**
 * Re-deliver the current in-flight auth prompt to a frontend that has just
 * (re)subscribed. WHY THIS EXISTS: ensureClaudeAuth runs inside the
 * ParticipantConnected ("User joined") handler and publishes claude_auth_*
 * over the LiveKit reliable data channel — but that fires ~5-6s BEFORE the
 * browser's data channel actually finishes subscribing (observed: auth_url at
 * :01, TrackSubscribed at :07). LiveKit reliable data is NOT buffered for a
 * peer that hasn't subscribed yet, so a no-auth user's one-shot "Connect
 * Claude" prompt is published to nobody and the modal never appears. Calling
 * this on TrackSubscribed (data channel confirmed up) re-delivers the exact
 * cached state. No-op (returns false) when no flow is in-flight — i.e. the
 * user is already authenticated — so it costs nothing on the common path.
 * Idempotent on the frontend (re-setting the same auth status is harmless).
 */
export function replayInFlightAuth(
  send: (type: string, payload: unknown) => void
): boolean {
  if (!inFlightAuth) return false
  send('claude_auth_required', {
    message: 'Claude authentication required. A login URL will appear shortly.',
  })
  if (inFlightAuth.lastUrl) {
    send('claude_auth_url', { url: inFlightAuth.lastUrl })
  }
  if (inFlightAuth.lastStatus === 'waiting_code') {
    send('claude_auth_waiting_code', {
      message: 'Paste the authentication code from the browser.',
    })
  }
  return true
}

/**
 * Ensure Claude is authenticated before proceeding.
 *
 * Check order:
 *   1. CLAUDE_CODE_OAUTH_TOKEN env var
 *   2. ~/.claude/.credentials.json file
 *   3. `claude auth status --json`
 *   3b. Fallback model key present (hasFallbackModelKey) → return immediately
 *       and emit `claude_auth_optional`; skipped when OSBORN_FORCE_CLAUDE_LOGIN=1
 *       or opts.force (user explicitly asked to sign in via `claude_auth_start`)
 *   4. Interactive OAuth flow (setup-token)
 *
 * Concurrency: if a previous call is still running its OAuth flow, new
 * callers attach to the existing flow rather than spawning a second pty.
 * This prevents the situation where LiveKit reconnects (e.g. after a
 * microphone-permission error) retrigger ensureClaudeAuth and the user
 * sees two different URLs / two different code_challenges racing.
 */
export async function ensureClaudeAuth(
  sendToFrontend: (type: string, payload: unknown) => void,
  opts: { force?: boolean } = {}
): Promise<{ submitCode?: (code: string) => void; done?: Promise<void> }> {
  // A flow is in flight but this machine already has a working model (a
  // fallback key) and nobody explicitly asked to sign in: this is a re-entry
  // (reload / back into /chat) while the optional on-demand sign-in is still
  // open. Don't block the session on it or re-raise the blocking modal (#71) —
  // run on the fallback and keep sign-in optional; the on-demand flow still
  // owns the code paste (pendingAuthSubmitCode) and claude_auth_start replays it.
  if (inFlightAuth && !inFlightAuthBlocksJoin(process.env, !!opts.force)) {
    console.log('🔑 ensureClaudeAuth: OAuth in flight but a fallback model is available — not blocking this join')
    try {
      sendToFrontend('claude_auth_optional', {
        message: 'Running on the fallback model. Sign in to Claude to upgrade.',
      })
    } catch (err) {
      console.warn('🔑 claude_auth_optional send failed:', err)
    }
    return {}
  }

  // If an auth flow is already running, attach to it and replay any
  // state we've already captured (the URL, any waiting_code prompt).
  if (inFlightAuth) {
    console.log('🔑 ensureClaudeAuth called while a flow is in-flight — attaching new subscriber')
    inFlightAuth.subscribers.push(sendToFrontend)
    // Replay the state the frontend needs to render the modal correctly.
    sendToFrontend('claude_auth_required', {
      message: 'Claude authentication required. A login URL will appear shortly.',
    })
    if (inFlightAuth.lastUrl) {
      sendToFrontend('claude_auth_url', { url: inFlightAuth.lastUrl })
    }
    if (inFlightAuth.lastStatus === 'waiting_code') {
      sendToFrontend('claude_auth_waiting_code', {
        message: 'Paste the authentication code from the browser.',
      })
    }
    return { submitCode: inFlightAuth.submitCode, done: inFlightAuth.done }
  }

  // Check 0: Restore token from volume if previously persisted
  if (!hasOAuthTokenEnv()) {
    try {
      const tokenFile = join(homedir(), '.claude', '.oauth-token')
      if (existsSync(tokenFile)) {
        const token = readFileSync(tokenFile, 'utf-8').trim()
        if (token.startsWith('sk-ant-')) {
          process.env.CLAUDE_CODE_OAUTH_TOKEN = token
          console.log('✅ Restored CLAUDE_CODE_OAUTH_TOKEN from persisted volume')
        }
      }
    } catch {}
  }

  // Check 1: Env var (cloud best practice — set via Fly secrets or persisted from setup-token).
  // Present is not working: a revoked token must read as signed out.
  if (hasOAuthTokenEnv() && (await verifyClaudeOAuthToken()) === 'revoked') {
    console.warn('⚠️  CLAUDE_CODE_OAUTH_TOKEN was rejected by Anthropic (revoked or expired) — treating Claude as signed out')
  }
  if (hasOAuthTokenEnv()) {
    console.log('✅ Claude authenticated via CLAUDE_CODE_OAUTH_TOKEN env var')
    return {}
  }

  // Check 2: Credentials file
  if (isClaudeAuthenticated()) {
    console.log('✅ Claude authenticated via credentials file')
    return {}
  }

  // Check 3: CLI status (handles Keychain on macOS, other storage backends)
  // (A rejected env token would be echoed back by the CLI as logged in, so skip it then.)
  const cliStatus = revokedOAuthToken && process.env.CLAUDE_CODE_OAUTH_TOKEN === revokedOAuthToken
    ? false
    : await checkClaudeAuthStatus()
  if (cliStatus) {
    console.log('✅ Claude authenticated (CLI status confirmed)')
    return {}
  }

  // Check 3b: Fallback key present — don't block the session on interactive
  // OAuth (which only ends on completion or a 5-minute timeout). Return the
  // "no wait" shape so the caller proceeds straight to applyAuthFallback(),
  // and tell the frontend Claude sign-in is an optional upgrade.
  // opts.force (the on-demand `claude_auth_start` path) bypasses this check.
  if (!opts.force && shouldSkipBlockingOAuth(process.env, false)) {
    console.log('🔑 Claude not authenticated — fallback key present, skipping blocking OAuth')
    try {
      sendToFrontend('claude_auth_optional', {
        message: 'Running on the fallback model. Sign in to Claude to upgrade.',
      })
    } catch (err) {
      console.warn('🔑 claude_auth_optional send failed:', err)
    }
    return {}
  }

  // Check 4: Need interactive OAuth flow
  console.log('🔑 Claude not authenticated — starting OAuth flow')

  // Create the in-flight record BEFORE spawning, and fan-out every
  // callback to all current subscribers. New subscribers that attach
  // later get replay of lastUrl / lastStatus from the deduped path
  // at the top of this function.
  const subscribers: Array<(type: string, payload: unknown) => void> = [sendToFrontend]
  const fanout = (type: string, payload: unknown) => {
    for (const sub of subscribers) {
      try { sub(type, payload) } catch (err) { console.warn('🔑 subscriber failed:', err) }
    }
  }

  fanout('claude_auth_required', {
    message: 'Claude authentication required. A login URL will appear shortly.',
  })

  const { handle, done } = runClaudeAuthFlow({
    onUrl: (url) => {
      console.log(`📤 Sending Claude auth URL to frontend (${url.length} chars)`)
      if (inFlightAuth) {
        inFlightAuth.lastUrl = url
        inFlightAuth.lastStatus = 'waiting'
      }
      fanout('claude_auth_url', { url })
    },
    onWaitingForCode: () => {
      console.log('📤 Sending code prompt to frontend')
      if (inFlightAuth) inFlightAuth.lastStatus = 'waiting_code'
      fanout('claude_auth_waiting_code', {
        message: 'Paste the authentication code from the browser.',
      })
    },
    onComplete: () => {
      // Upgrade guard: a tier-3 user just completed REAL Claude login. Clear
      // the OpenRouter redirect env (only if the fallback set it) so this
      // session — and the next cold start — use the real OAuth token instead
      // of staying pinned to OpenRouter.
      if (clearAuthFallbackIfActive()) fallbackClearedByLogin = true
      // Include the captured token so the frontend can persist it to the
      // host-persistent layer via the Sprites API. Without this, credentials
      // written inside the service container's ephemeral overlay are lost on
      // every warm→running transition (service re-registration creates a
      // fresh container).
      fanout('claude_auth_complete', {
        message: 'Claude authenticated successfully. Starting voice session...',
        token: process.env.CLAUDE_CODE_OAUTH_TOKEN || undefined,
      })
    },
    onError: (message) => {
      fanout('claude_auth_error', { message })
    },
  })

  // Publish the in-flight record so concurrent callers attach to it.
  inFlightAuth = {
    submitCode: handle.submitCode,
    done,
    lastUrl: null,
    lastStatus: null,
    subscribers,
  }

  // Clear the in-flight record once the flow settles, success or failure.
  done.finally(() => {
    console.log('🔑 OAuth flow settled — clearing in-flight guard')
    inFlightAuth = null
  })

  return { submitCode: handle.submitCode, done }
}

// ─────────────────────────────────────────
// On-demand Claude sign-in (claude_auth_start)
// ─────────────────────────────────────────

let onDemandAuth: Promise<{ fallbackCleared: boolean }> | null = null

/** True while a claude_auth_start-initiated flow is running. */
export function isOnDemandAuthInFlight(): boolean {
  return onDemandAuth !== null
}

/**
 * Start Claude OAuth on demand — the upgrade path after ensureClaudeAuth()
 * skipped the blocking flow because a fallback key exists. Guarded: a second
 * call while one is running does NOT start another flow (started=false, same
 * result promise).
 *
 * `submitCode` get/set bind the caller's pendingAuthSubmitCode slot; on settle
 * the slot is cleared only if it still holds THIS flow's submitCode.
 *
 * Resolves `{ fallbackCleared }` — true only when a fallback redirect was
 * active and is now gone (the caller should then request a deferred session
 * restart). Already-authenticated → no flow, fallbackCleared reflects only
 * whether a stale fallback was active.
 */
export function startClaudeAuthOnDemand(
  sendToFrontend: (type: string, payload: unknown) => void,
  submitCode: {
    get: () => ((code: string) => void) | null
    set: (fn: ((code: string) => void) | null) => void
  },
  deps: { ensure?: typeof ensureClaudeAuth } = {},
): { started: boolean; result: Promise<{ fallbackCleared: boolean }> } {
  if (onDemandAuth) {
    console.log('🔑 claude_auth_start: on-demand flow already in flight — not starting another')
    return { started: false, result: onDemandAuth }
  }
  const ensure = deps.ensure ?? ensureClaudeAuth
  const run = async (): Promise<{ fallbackCleared: boolean }> => {
    try {
      const authResult = await ensure(sendToFrontend, { force: true })
      if (authResult.submitCode && authResult.done) {
        const mine = authResult.submitCode
        submitCode.set(mine)
        try {
          await authResult.done
        } finally {
          if (submitCode.get() === mine) submitCode.set(null)
        }
      } else {
        sendToFrontend('claude_auth_complete', { message: 'Claude is already authenticated.' })
      }
      // onComplete may already have cleared it — consume that signal too.
      const cleared = clearAuthFallbackIfActive()
      const clearedByLogin = consumeFallbackClearedByLogin()
      return { fallbackCleared: cleared || clearedByLogin }
    } catch (err: any) {
      console.error('❌ On-demand Claude authentication failed:', err?.message)
      sendToFrontend('claude_auth_error', { message: err?.message || 'Authentication failed' })
      return { fallbackCleared: false }
    }
  }
  const p = run().finally(() => { onDemandAuth = null })
  onDemandAuth = p
  return { started: true, result: p }
}
