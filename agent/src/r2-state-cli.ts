#!/usr/bin/env node
// Standalone CLI around the R2 workspace sync, for the sandbox boot script to
// drive hydrate/checkpoint WITHOUT importing the agent. It only pulls in
// r2-state.ts (which imports node:* only), so the compiled output runs on any
// Node 18+ with the R2_* env set — independent of the published `osborn`.
//
//   node r2-state-cli.js hydrate     # pull workspace from R2 before the agent starts
//   node r2-state-cli.js checkpoint  # tar + push once
//   node r2-state-cli.js watch [ms]  # periodic checkpoints + a final flush on SIGTERM
//
// Exit code is always 0 for hydrate/checkpoint: a sync store that's briefly
// unreachable must never block the machine from booting or the agent from running.

import { hydrateWorkspace, checkpointWorkspace, startWorkspaceCheckpoints, r2Config, workspaceStateKey } from './r2-state.js'

async function main(): Promise<void> {
  const cmd = process.argv[2]
  if (!r2Config()) {
    console.log('[r2-state-cli] R2 not configured (R2_* unset) — skipping', cmd || '')
    return
  }
  if (!workspaceStateKey()) {
    console.log('[r2-state-cli] no OSBORN_OWNER_USER_ID / FLY_APP_NAME — no state key, skipping', cmd || '')
    return
  }

  switch (cmd) {
    case 'hydrate':
      await hydrateWorkspace()
      return
    case 'checkpoint':
      await checkpointWorkspace()
      return
    case 'watch': {
      const ms = Math.max(30_000, Number(process.argv[3]) || 120_000)
      console.log(`[r2-state-cli] watching — checkpoint every ${ms}ms`)
      startWorkspaceCheckpoints(ms)
      // Keep the process alive; the interval + SIGTERM flush do the work.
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
  // Deliberately exit 0 on hydrate/checkpoint so boot never breaks on a sync hiccup.
})
