// Client-safe half of org-migration.ts (no node imports): the stepper's step list.
// The fleet steps (image, replicate, pull, verify) and "delete old org" wait for #862's routes; add them here when they land.

export type StepId = 'confirm' | 'cutover'

export const MIGRATION_STEPS: { id: StepId; title: string; detail: string; destructive?: boolean }[] = [
  { id: 'confirm', title: 'Confirm users', detail: 'Check every migrated user before the flip.' },
  { id: 'cutover', title: 'Cutover', detail: 'Back up rows, then flip the pointers. Refuses without a backup.', destructive: true },
]
