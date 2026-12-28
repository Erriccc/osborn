#!/usr/bin/env node
// Standalone CLI around the workspace state sync, for the sandbox boot script
// to drive hydrate/checkpoint WITHOUT importing the agent. It only pulls in
// r2-state.ts (node:* deps), so the compiled output runs on any Node 18+ next
// to the published `osborn`. The machine needs no storage credential — only
// OSBORN_FRONTEND_URL + its own OSBORN_SYNC_TOKEN (both already forwarded).
//
//   node r2-state-cli.js hydrate     # pull workspace before the agent starts
//   node r2-state-cli.js checkpoint  # tar + push once
//   node r2-state-cli.js watch [ms]  # periodic checkpoints + a final flush on SIGTERM
//
// Exit codes: `hydrate` exits 1 ONLY when saved state exists but could not be
// read — the entrypoint then skips the watcher, because the first checkpoint
// would push an empty ~/.claude over the user's real workspace. Everything else
// exits 0: a sync hiccup must never block the machine from booting.

import { hydrateWorkspace, checkpointWorkspace, startWorkspaceCheckpoints, stateSyncConfig } from './r2-state.js'

async function main(): Promise<void> {
  const cmd = process.argv[2]
  if (!stateSyncConfig()) {
    console.log('[r2-state-cli] state sync not configured (OSBORN_FRONTEND_URL / OSBORN_SYNC_TOKEN unset) — skipping', cmd || '')
    return
  }

  switch (cmd) {
    case 'hydrate':
      if ((await hydrateWorkspace()) === 'failed') process.exitCode = 1
      return
    case 'checkpoint':
      await checkpointWorkspace()
      return
    case 'watch': {
      const ms = Math.max(30_000, Number(process.argv[3]) || 300_000)
      console.log(`[r2-state-cli] watching — checkpoint every ${ms}ms`)
      startWorkspaceCheckpoints(ms)
      // Keep the process alive; the (ref'd) interval + SIGTERM flush do the work.
      await new Promise<void>(() => {})
      return
    }
    default:
      console.error('usage: r2-state-cli <hydrate|checkpoint|watch [intervalMs]>')
      process.exitCode = 2
  }
}

main().catch((e) => {
  console.error('[r2-state-cli] error:', (e as Error).message)
  // Deliberately exit 0 so boot never breaks on a sync hiccup.
})
