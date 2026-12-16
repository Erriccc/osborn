/**
 * loops-flush-worker.ts — DETACHED worker entry for follow-through filing (#378).
 *
 *   node loops-flush-worker.js --session <id> --cwd <dir> [--reason <r>]
 *       one session (spawned by launchLoopsFlush at session end, recycle, idle exit, stop signals)
 *   node loops-flush-worker.js --last
 *       the last foreground session (spawned by bin/cli.js after an abnormal agent exit)
 *   node loops-flush-worker.js --drain
 *       every session ledger on the machine with unfiled items (next start)
 *
 * Self-contained: never throws, always exits.
 */
// The worker runs with the spawner's env: bin/cli.js (abnormal exit) loads neither agent/.env nor the saved secrets,
// so load them and shape the auth env the way index.ts does, or the issue filer (needs a model route and its cap) would be skipped.
import { config as loadDotenv } from 'dotenv'
import { statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import '../boot-secrets.js'
import { applyAuthFallback } from '../claude-auth.js'
import { flushSession, sweepable } from '../loops-flush.js'
import { readPublicSince } from '../config.js'
import { fileableLoops, listLedgers, planUpdates, readLoopRecordsAt } from '../loops-ledger.js'
import { readLastSession } from './lens-paths.js'
import { isFollowThroughEnabled } from './lens-launch.js'

loadDotenv({ path: join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env') })
try { applyAuthFallback() } catch {} // the filer's SDK subprocess inherits this env

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main(): Promise<number> {
  // The kill switch also covers bin/cli.js's abnormal-exit spawn, which does not check it.
  if (!isFollowThroughEnabled()) return 0
  const targets: Array<{ id: string; cwd: string }> = []
  if (process.argv.includes('--drain')) {
    // --idle-min N (the periodic sweep, #452) leaves alone a ledger written in the last N minutes and any --skip session.
    const idleMs = (Number(arg('--idle-min')) || 0) * 60_000
    const live = new Set((arg('--skip') ?? '').split(',').filter(Boolean))
    const now = Date.now()
    for (const l of listLedgers()) {
      if (idleMs || live.size) {
        let m = 0
        try { m = statSync(l.path).mtimeMs } catch { continue }
        if (!sweepable(m, now, idleMs, live, l.sessionId)) continue
      }
      if (l.cwd && readPublicSince(l.cwd) && (fileableLoops(readLoopRecordsAt(l.path)).length || planUpdates(readLoopRecordsAt(l.path)).length)) targets.push({ id: l.sessionId, cwd: l.cwd })
    }
  } else if (process.argv.includes('--last')) {
    const last = readLastSession()
    if (last) targets.push(last)
  } else {
    const id = arg('--session')
    const cwd = arg('--cwd')
    if (id && cwd) targets.push({ id, cwd })
  }
  const reason = arg('--reason') ?? (process.argv.includes('--drain') ? 'drain' : process.argv.includes('--last') ? 'abnormal-exit' : 'session-end')
  for (const t of targets) {
    try {
      const r = await flushSession(t.id, t.cwd)
      // The repo is the one the server reports for the project's confirmed link (#653); `needs link` projects filed nothing.
      const held = r.held?.length ? ` held=${r.held.map((h) => `${h.id}${h.why ? `(${h.why})` : ''}`).join(',')}` : ''
      process.stderr.write(`[follow-through] ${new Date().toISOString()} ${reason} ${t.id.slice(0, 8)}: ${r.status} filed=${r.filed}${r.projectId ? ` project=${r.projectId}` : ''}${r.repo ? ` repo=${r.repo}` : ''}${r.needsLink?.length ? ` needs link=${r.needsLink.join(',')}` : ''}${held}${r.detail ? ` ${r.detail}` : ''}\n`)
    } catch (err) {
      process.stderr.write(`[follow-through] ${reason} ${t.id.slice(0, 8)}: error ${err instanceof Error ? err.message : String(err)}\n`)
    }
  }
  return 0
}

main()
  .then((code) => process.exit(code))
  .catch(() => process.exit(1))
