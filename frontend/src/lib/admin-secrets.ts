/**
 * admin-secrets.ts — pure helpers behind /api/admin/secrets.
 *
 * Kept out of the route handler so the parts that decide what gets written to
 * a user's machine are testable without standing up Next, Supabase and Fly.
 */

import { PLATFORM_ENV_SPEC } from './platform-env'

/**
 * Keys that choose the provider/model rather than supply a credential, and so
 * are admin-only: they are written to the Fly machine config, never through the
 * agent's /secrets endpoint. See the trust-boundary note on setMachineEnv
 * (lib/machines.ts) for why. Deliberately absent from PLATFORM_ENV_SPEC — every
 * host-env entry there is auto-forwarded and would overwrite a per-machine pin
 * on the next image roll.
 */
export const ROUTING_KEYS = ['OSBORN_FORCE_PROVIDER', 'OSBORN_FALLBACK_MODEL']

/**
 * Credential keys a MACHINE'S OWN USER may write, through the agent's /secrets
 * endpoint. DERIVED from the one authoritative registry rather than hand-listed —
 * the same set is spelled out in agent/src/env-keys.ts (USER_SECRET_KEYS), and a
 * third copy here would be a third thing to forget when a key is added.
 */
export const USER_WRITABLE_KEYS: string[] = PLATFORM_ENV_SPEC
  .filter((e) => e.scope === 'user' && e.source === 'host-env')
  .map((e) => e.key)

/**
 * Everything an ADMIN may write: the user credentials plus the routing keys,
 * which take a different and more privileged channel (see ROUTING_KEYS below).
 *
 * The agent re-checks the credential half anyway; filtering here turns a typo
 * into one 400 the operator sees instead of a silent per-machine 'rejected'
 * buried in eighteen results.
 */
export const WRITABLE_KEYS: string[] = [...USER_WRITABLE_KEYS, ...ROUTING_KEYS]

export function isWritableKey(key: string): boolean {
  return WRITABLE_KEYS.includes(key)
}

export type PickResult =
  | { ok: true; values: Record<string, string> }
  | { ok: false; error: string }

/**
 * Validate a request body's `values` map.
 *
 * Rules, each one deliberate:
 *  - a non-object body is rejected rather than coerced, so `values: null` can
 *    never read as "write nothing, succeed";
 *  - a key outside the allowlist fails the WHOLE request. Partially applying a
 *    batch that contained a typo would leave the fleet in a state the operator
 *    did not ask for and cannot see;
 *  - a non-string value becomes '', which the agent treats as DELETE. That is
 *    the safe reading of `{"ANTHROPIC_API_KEY": null}`: clear it, never store
 *    the literal "null" as a credential;
 *  - an empty map is rejected, so an empty form submit is not a no-op that
 *    reports success.
 */
export function pickWritableValues(raw: unknown): PickResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'values must be an object of { KEY: value }' }
  }
  const values: Record<string, string> = {}
  const rejected: string[] = []
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isWritableKey(k)) { rejected.push(k); continue }
    values[k] = typeof v === 'string' ? v : ''
  }
  if (rejected.length) return { ok: false, error: `Not writable: ${rejected.join(', ')}` }
  if (Object.keys(values).length === 0) return { ok: false, error: 'No writable keys supplied' }
  return { ok: true, values }
}

/** Tier names OSBORN_FORCE_PROVIDER accepts; mirrors claude-auth's FORCEABLE_PROVIDERS. */
export const FORCEABLE_PROVIDERS = ['claude', 'anthropic', 'zai', 'openrouter'] as const

/**
 * Reject a provider pin the agent would silently ignore. Without this the UI
 * could "successfully" write OSBORN_FORCE_PROVIDER=openai, the agent would drop
 * it as unrecognised, and the operator would be left believing the fleet moved.
 * An empty string is valid — it clears the pin back to the normal ladder.
 */
export function validateProviderPin(values: Record<string, string>): string | null {
  const pin = values.OSBORN_FORCE_PROVIDER
  if (pin === undefined || pin === '') return null
  return (FORCEABLE_PROVIDERS as readonly string[]).includes(pin.trim().toLowerCase())
    ? null
    : `OSBORN_FORCE_PROVIDER must be one of ${FORCEABLE_PROVIDERS.join(', ')} (or empty for auto)`
}

/**
 * Count outcomes for the response. Separate from the per-machine list because
 * the tally is what tells an operator at a glance that, say, 11 of 18 machines
 * were asleep and still hold the old key.
 */
export function tallyOutcomes(results: { status: string }[]): Record<string, number> {
  return results.reduce<Record<string, number>>((acc, r) => {
    acc[r.status] = (acc[r.status] ?? 0) + 1
    return acc
  }, {})
}

/**
 * True when some machines in scope did NOT receive the write.
 *
 * 'applied-on-next-start' counts as received: the config is on the machine, it
 * simply is not read until boot. A machine that was skipped, unreachable or
 * failed has NOT received it and is what this warns about.
 */
export function isPartialRollout(tally: Record<string, number>): boolean {
  const total = Object.values(tally).reduce((a, b) => a + b, 0)
  const received = (tally.applied ?? 0) + (tally['applied-on-next-start'] ?? 0)
  return total > 0 && received < total
}


/** Split a write into the live credential channel and the admin-only config channel (ROUTING_KEYS). */
export function splitByWriteChannel(values: Record<string, string>): {
  credentials: Record<string, string>
  routing: Record<string, string>
} {
  const credentials: Record<string, string> = {}
  const routing: Record<string, string> = {}
  for (const [k, v] of Object.entries(values)) {
    if (ROUTING_KEYS.includes(k)) routing[k] = v
    else credentials[k] = v
  }
  return { credentials, routing }
}
