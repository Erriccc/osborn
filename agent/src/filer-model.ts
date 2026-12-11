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
import { query } from '@anthropic-ai/claude-agent-sdk'
import { tmpdir } from 'node:os'
import { isClaudeAuthenticated } from './claude-auth.js'
import { cleanEnvKey, zaiApiKey } from './env-key.js'

export type FilerRoute = 'claude-login' | 'anthropic-key' | 'zai' | 'openrouter'
export type FilerModelCall = (system: string, user: string, opts: { timeoutMs: number }) => Promise<string | null>

/** The route the main agent would use right now, or null. Read-only: never changes env. */
export function filerRoute(env: NodeJS.ProcessEnv = process.env, claudeLogin: () => boolean = isClaudeAuthenticated): FilerRoute | null {
  if (claudeLogin()) return 'claude-login'
  if (cleanEnvKey(env.ANTHROPIC_API_KEY) || cleanEnvKey(env.ANTHROPIC_AUTH_TOKEN)) return 'anthropic-key'
  if (zaiApiKey(env)) return 'zai'
  if (cleanEnvKey(env.OPENROUTER_API_KEY)) return 'openrouter'
  return null
}

/** Haiku on a Claude login or key; on a z.ai / OpenRouter route the fast model applyAuthFallback() set. */
export function filerModel(route: FilerRoute, env: NodeJS.ProcessEnv = process.env): string {
  if (route === 'zai' || route === 'openrouter') return cleanEnvKey(env.ANTHROPIC_SMALL_FAST_MODEL) || 'haiku'
  return 'haiku'
}

/** One tool-less turn on the active route. Null on any failure or an empty answer. */
export const runFilerModel: FilerModelCall = async (system, user, { timeoutMs }) => {
  const route = filerRoute()
  if (!route) return null
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    let out = ''
    for await (const m of query({
      prompt: user,
      options: {
        cwd: tmpdir(),
        model: filerModel(route),
        maxTurns: 1,
        systemPrompt: system,
        settingSources: [],
        permissionMode: 'default',
        canUseTool: async () => ({ behavior: 'deny', message: 'No tools for the issue filer.' }),
        abortController: ac,
      },
    })) {
      if (m.type === 'result' && m.subtype === 'success') out = m.result
    }
    return out || null
  } catch (e: any) {
    console.warn(`[issue-filer] model call failed on ${route}: ${String(e?.message ?? e).slice(0, 160)}`)
    return null
  } finally {
    clearTimeout(timer)
  }
}
