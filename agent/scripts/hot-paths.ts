/**
 * Print the most used workflows of a project's session stores.
 *   npx tsx scripts/hot-paths.ts [--db <session.db> | --cwd <dir>] [--top 10] [--json]
 * With --cwd it sums every session.db under that project; counts only, never message text.
 */
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { openStore, getOsbRoot } from '../src/session-store.js'
import { hotPaths, formatHotPaths, type HotPaths } from '../src/hot-paths.js'

const args = process.argv.slice(2)
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined }
const cwd = opt('cwd') || process.cwd()
const top = Number(opt('top')) || 10
const dbs = opt('db') ? [opt('db')!] : (() => {
  const root = getOsbRoot(cwd)
  return existsSync(root) ? readdirSync(root).map(s => join(root, s, 'session.db')).filter(existsSync) : []
})()
if (!dbs.length || dbs.some(d => !existsSync(d))) { console.error(`No session store found under ${getOsbRoot(cwd)}`); process.exit(1) }

const sum = (xs: { name: string; count: number }[][]) => {
  const m = new Map<string, number>()
  for (const x of xs.flat()) m.set(x.name, (m.get(x.name) ?? 0) + x.count)
  return [...m].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, top)
}
const parts: HotPaths[] = dbs.map(p => { const db = openStore(p, { readonly: true }); try { return hotPaths(db, { top: 1000, scope: opt('db') ? undefined : cwd }) } finally { db.close() } })
const total: HotPaths = {
  toolCalls: parts.reduce((a, p) => a + p.toolCalls, 0), delegations: parts.reduce((a, p) => a + p.delegations, 0),
  subAgentRuns: parts.reduce((a, p) => a + p.subAgentRuns, 0), tools: sum(parts.map(p => p.tools)), pairs: sum(parts.map(p => p.pairs)),
}
console.log(args.includes('--json') ? JSON.stringify(total, null, 2) : formatHotPaths(total))
