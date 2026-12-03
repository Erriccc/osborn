/**
 * File restore to a chat moment (#779): the rule for a confirm. A restore runs only
 * after a preview of the same restore point, within 2 minutes, with the agent idle
 * before and after a fresh dry run that shows the same files and line counts.
 */
export interface DryRun { canRewind: boolean; filesChanged?: string[]; insertions?: number; deletions?: number }
/** `files`: the dry run's `dryRunKey`; null when it cannot rewind, so a confirm never matches a refused re-check. */
export interface RewindPreviewed { id: string; at: number; files: string | null }

export const REWIND_PREVIEW_TTL_MS = 120_000

export const dryRunKey = (p: DryRun): string | null =>
  p.canRewind ? JSON.stringify([[...(p.filesChanged || [])].sort(), p.insertions || 0, p.deletions || 0]) : null

export type ConfirmStep = 'preview_first' | 'busy' | 'files_changed' | 'go'

/** The first gate a confirm fails; `fresh` is the dry run taken just now. */
export function confirmGate(
  previewed: RewindPreviewed | null, id: string, now: number, idleBefore: boolean, fresh: DryRun | null, idleAfter: boolean,
): ConfirmStep {
  if (!previewed || previewed.id !== id || now - previewed.at > REWIND_PREVIEW_TTL_MS) return 'preview_first'
  if (!idleBefore) return 'busy'
  if (!fresh || dryRunKey(fresh) !== previewed.files) return 'files_changed'
  return idleAfter ? 'go' : 'busy'
}
