// Client-safe half of org-migration.ts (no node imports): the stepper's step list and the delete gate.

const DELETE_OLD_WINDOW_MS = 7 * 24 * 3600 * 1000

/** The "delete old org" step opens only after a safety window since the cutover. */
export function deleteOldGate(cutoverAt: string | null, now = Date.now(), windowMs = DELETE_OLD_WINDOW_MS): { open: boolean; opensAt: string | null } {
  const t = cutoverAt ? Date.parse(cutoverAt) : NaN
  if (Number.isNaN(t)) return { open: false, opensAt: null }
  const opensAt = t + windowMs
  return { open: now >= opensAt, opensAt: new Date(opensAt).toISOString() }
}

export type StepId = 'image' | 'replicate' | 'pull' | 'verify' | 'confirm' | 'cutover' | 'delete'

export const MIGRATION_STEPS: { id: StepId; title: string; detail: string; destructive?: boolean }[] = [
  { id: 'image', title: 'Build image', detail: 'Build and push the sandbox image to the new org.' },
  { id: 'replicate', title: 'Replicate', detail: 'Create each app, volume and machine in the new org with env copied.' },
  { id: 'pull', title: 'Pull data', detail: 'Each new machine pulls sessions and the Claude login from its source.' },
  { id: 'verify', title: 'Verify parity', detail: 'Compare session and file counts per user.' },
  { id: 'confirm', title: 'Confirm users', detail: 'Check every migrated user before the flip.' },
  { id: 'cutover', title: 'Cutover', detail: 'Back up rows, then flip the pointers. Refuses without a backup.', destructive: true },
  { id: 'delete', title: 'Delete old org', detail: 'The old apps are the rollback until it opens.', destructive: true },
]

/** The only pull skip that is fine: a machine with no sync token has nothing to pull and self-heals. */
export const DORMANT_REASON = 'no reachable sync token (dormant)'
