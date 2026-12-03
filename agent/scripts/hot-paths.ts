/**
 * Print the most used workflows of a project's session stores.
 *   npx tsx scripts/hot-paths.ts [--db <session.db> | --cwd <dir>] [--top 10] [--json] [--upload]
 * --upload sends the counts (never text) to the frontend, only with OSBORN_UPLOAD_AGGREGATES=on and OSBORN_SYNC_TOKEN set.
 * With --cwd it sums every session.db under that project; counts only, never message text.
 */
import { existsSync } from 'node:fs'
import { openStore, getOsbRoot, listStores, recallScope } from '../src/session-store.js'
import { uploadAggregate } from '../src/aggregate-upload.js'
import { osbornFrontendUrl } from '../src/pushover.js'
import { hotPaths, mergeHotPaths, formatHotPaths } from '../src/hot-paths.js'

const args = process.argv.slice(2)
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined }
const cwd = opt('cwd') || process.cwd()
const top = Number(opt('top')) || 10
const dbs = opt('db') ? [opt('db')!] : listStores(cwd).map(s => s.path)
if (!dbs.length || dbs.some(d => !existsSync(d))) { console.error(`No session store found under ${getOsbRoot(cwd)}`); process.exit(1) }

const scope = opt('db') ? undefined : recallScope(cwd)
const parts = dbs.map(p => { const db = openStore(p, { readonly: true }); try { return hotPaths(db, { top: Infinity, scope }) } finally { db.close() } })
const total = mergeHotPaths(parts, top)
console.log(args.includes('--json') ? JSON.stringify(total, null, 2) : formatHotPaths(total))
if (args.includes('--upload')) console.error(await uploadAggregate(total, { frontendUrl: osbornFrontendUrl(), syncToken: process.env.OSBORN_SYNC_TOKEN }))
