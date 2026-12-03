/**
 * aggregate-upload.ts: the opt-in upload of hot-path aggregates (#846, part of #379).
 * Only an allowlisted shape leaves the machine: whole-number counts and tool names (identifiers, never message
 * text). `buildAggregate` throws on anything else, and `uploadAggregate` runs only with
 * OSBORN_UPLOAD_AGGREGATES=on plus the machine's sync token. The frontend route re-checks the same shape.
 */
import type { HotPaths, HotCount } from './hot-paths.js'
import { postToFrontend, refusalDetail } from './follow-through-client.js'

export const AGGREGATE_VERSION = 1
export const AGGREGATE_MAX_ROWS = 50
/** A tool name, or two joined by " → " (hot-paths pairs). Identifier characters only, so no prose fits. */
export const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,79}( → [A-Za-z][A-Za-z0-9_.:-]{0,79})?$/

export interface Aggregate { v: 1; toolCalls: number; delegations: number; subAgentRuns: number; tools: HotCount[]; pairs: HotCount[] }

const count = (n: unknown, what: string): number => {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new Error(`aggregate: ${what} is not a whole count`)
  return n
}
const rows = (xs: unknown, what: string): HotCount[] => {
  if (!Array.isArray(xs) || xs.length > AGGREGATE_MAX_ROWS) throw new Error(`aggregate: ${what} is not a short list`)
  return xs.map(x => {
    if (!x || typeof x !== 'object' || Object.keys(x).sort().join() !== 'count,name') throw new Error(`aggregate: ${what} row has other fields`)
    if (typeof x.name !== 'string' || !TOOL_NAME.test(x.name)) throw new Error(`aggregate: ${what} name is not a tool name`)
    return { name: x.name, count: count(x.count, `${what} count`) }
  })
}

/** Copies only the allowlisted fields of `h`; throws when a value is not in shape. Never reads any other field. */
export function buildAggregate(h: HotPaths): Aggregate {
  return {
    v: AGGREGATE_VERSION,
    toolCalls: count(h.toolCalls, 'toolCalls'), delegations: count(h.delegations, 'delegations'), subAgentRuns: count(h.subAgentRuns, 'subAgentRuns'),
    tools: rows(h.tools, 'tools'), pairs: rows(h.pairs, 'pairs'),
  }
}

/** Strict check of an unknown payload: exactly the allowlisted keys, nothing else. */
export function isAggregate(x: any): x is Aggregate {
  if (!x || typeof x !== 'object' || Object.keys(x).sort().join() !== 'delegations,pairs,subAgentRuns,toolCalls,tools,v' || x.v !== AGGREGATE_VERSION) return false
  try { buildAggregate(x); return true } catch { return false }
}

export const uploadEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => /^(on|1|true)$/i.test(env.OSBORN_UPLOAD_AGGREGATES || '')

/** Posts the aggregate; returns a one-line outcome. Off by default: sends nothing unless the switch and token are set. */
export async function uploadAggregate(h: HotPaths, o: { frontendUrl: string; syncToken?: string; fetchFn?: typeof fetch; env?: NodeJS.ProcessEnv }): Promise<string> {
  if (!uploadEnabled(o.env)) return 'not uploaded: set OSBORN_UPLOAD_AGGREGATES=on to opt in'
  if (!o.syncToken) return 'not uploaded: no OSBORN_SYNC_TOKEN'
  try {
    const r = await postToFrontend(o.fetchFn ?? fetch, `${o.frontendUrl}/api/aggregates`, o.syncToken, buildAggregate(h), 10_000)
    return r.ok ? 'uploaded' : `not uploaded: ${refusalDetail(r.status, await r.json().catch(() => null))}`
  } catch (e: any) { return `not uploaded: ${String(e?.message || e).slice(0, 80)}` }
}
