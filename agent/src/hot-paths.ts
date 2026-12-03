/**
 * hot-paths.ts: rank the most used workflows in a session recall store (#846, part of #379).
 * A workflow here is a tool or a pair of tools used back to back inside one source (the main thread or one
 * sub-agent file). Reads only `tool_name`, `source` and `cwd` from the `content` table, never the text blob.
 */
import type Database from 'better-sqlite3'
import { rowInScope } from './session-store.js'
import { DELEGATION_CALLS } from './dispatch.js'

export interface HotCount { name: string; count: number }
export interface HotPaths {
  toolCalls: number
  tools: HotCount[]
  pairs: HotCount[]
  subAgentRuns: number
  delegations: number
}

export const rank = (m: Map<string, number>, top: number): HotCount[] =>
  [...m].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, top)

/** Sum several stores' results; each part must be computed with `top: Infinity` so nothing is cut before the sum. */
export function mergeHotPaths(parts: HotPaths[], top = 10): HotPaths {
  const add = (pick: (p: HotPaths) => HotCount[]) => {
    const m = new Map<string, number>()
    for (const x of parts.flatMap(pick)) m.set(x.name, (m.get(x.name) ?? 0) + x.count)
    return rank(m, top)
  }
  const n = (f: (p: HotPaths) => number) => parts.reduce((a, p) => a + f(p), 0)
  return { toolCalls: n(p => p.toolCalls), delegations: n(p => p.delegations), subAgentRuns: n(p => p.subAgentRuns), tools: add(p => p.tools), pairs: add(p => p.pairs) }
}

/** `scope` is a project dir: rows recorded outside it are left out (recallScope's rule). */
export function hotPaths(db: Database.Database, opts: { top?: number; scope?: string } = {}): HotPaths {
  const top = opts.top ?? 10
  const rows = db.prepare(`SELECT source, tool_name, cwd FROM content WHERE msg_type = 'tool_use' AND tool_name IS NOT NULL ORDER BY source, id`).all() as { source: string; tool_name: string; cwd: string | null }[]
  const tools = new Map<string, number>(), pairs = new Map<string, number>(), subs = new Set<string>()
  let toolCalls = 0, delegations = 0, prevSource = '', prevTool = ''
  for (const r of rows) {
    if (!rowInScope(r.cwd, opts.scope)) continue
    toolCalls++
    tools.set(r.tool_name, (tools.get(r.tool_name) ?? 0) + 1)
    if (DELEGATION_CALLS.has(r.tool_name)) delegations++
    if (r.source !== 'main') subs.add(r.source)
    if (r.source === prevSource) { const k = `${prevTool} → ${r.tool_name}`; pairs.set(k, (pairs.get(k) ?? 0) + 1) }
    prevSource = r.source; prevTool = r.tool_name
  }
  return { toolCalls, tools: rank(tools, top), pairs: rank(pairs, top), subAgentRuns: subs.size, delegations }
}

export function formatHotPaths(h: HotPaths): string {
  const list = (xs: HotCount[]) => xs.length ? xs.map((x, i) => `${String(i + 1).padStart(2)}. ${String(x.count).padStart(5)}  ${x.name}`).join('\n') : '  (none)'
  return [`${h.toolCalls} tool calls, ${h.delegations} delegations, ${h.subAgentRuns} sub-agent runs`, '', 'Top tools', list(h.tools), '', 'Top workflows (tool pairs in a row)', list(h.pairs)].join('\n')
}
