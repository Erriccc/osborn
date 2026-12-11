/**
 * filer-model.ts — the issue filer's one-shot model call (#1056).
 *
 * The filer used to need a raw ANTHROPIC_API_KEY, which a cloud machine signed in with a Claude login does not
 * have, so the after-call flush never filed. It now rides the route the main agent answers on: a one-shot Agent
 * SDK `query()` with no tools and one turn. `applyAuthFallback()` (claude-auth.ts, run at boot) has already
 * shaped process.env for the active tier, so the subprocess inherits the right credentials; this file only
 * names the route (read-only, same order as that ladder) so the flush can log it and refuse with one clear
 * reason when there is none.
 */
import { tmpdir } from 'node:os'
import { runOneShotQuery } from './text-turn.js'
import { isClaudeAuthenticated } from './claude-auth.js'
import { cleanEnvKey, zaiApiKey } from './env-key.js'

export type FilerRoute = 'claude-login' | 'anthropic-key' | 'zai' | 'openrouter'
export type FilerModelCall = (system: string, user: string, opts: { timeoutMs: number }) => Promise<string | null>

/** The route the main agent would use right now, or null. Read-only: never changes env. */
export function filerRoute(env: NodeJS.ProcessEnv = process.env, claudeLogin: () => boolean = isClaudeAuthenticated): FilerRoute | null {
  if (claudeLogin()) return 'claude-login'
  // applyAuthFallback() has already rewritten env for a z.ai / OpenRouter tier (token set, base URL redirected).
  const base = cleanEnvKey(env.ANTHROPIC_BASE_URL) || ''
  if (/openrouter\./i.test(base)) return 'openrouter'
  if (/z\.ai/i.test(base)) return 'zai'
  if (cleanEnvKey(env.ANTHROPIC_API_KEY) || cleanEnvKey(env.ANTHROPIC_AUTH_TOKEN)) return 'anthropic-key'
  if (zaiApiKey(env)) return 'zai'
  if (cleanEnvKey(env.OPENROUTER_API_KEY)) return 'openrouter'
  return null
}

/** The fast model applyAuthFallback() set for a z.ai / OpenRouter tier (read from env, so any route shape works), else Haiku. */
export function filerModel(env: NodeJS.ProcessEnv = process.env): string {
  return cleanEnvKey(env.ANTHROPIC_SMALL_FAST_MODEL) || 'haiku'
}

/** One tool-less turn on the active route. Null on any failure or an empty answer. */
export const runFilerModel: FilerModelCall = async (system, user, { timeoutMs }) => {
  const route = filerRoute()
  if (!route) return null
  try {
    const out = await runOneShotQuery(user, {
      cwd: tmpdir(),
      model: filerModel(),
      maxTurns: 1,
      systemPrompt: system,
      settingSources: [],
      tools: [],
      persistSession: false, // a filer run must not leave a transcript the next call could resume
      permissionMode: 'default',
      canUseTool: async () => ({ behavior: 'deny', message: 'No tools for the issue filer.' }),
    }, timeoutMs)
    return out || null
  } catch (e: any) {
    console.warn(`[issue-filer] model call failed on ${route}: ${String(e?.message ?? e).slice(0, 160)}`)
    return null
  }
}
