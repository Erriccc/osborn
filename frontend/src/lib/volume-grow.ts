// Auto-grow of a machine's Fly volume (#429): at 85% full, add 10 GB, up to a 100 GB ceiling.
// Fly volumes can be extended but never shrunk, so every step is capped and the caller logs it.

export const GROW_AT_PCT = 85
export const GROW_STEP_GB = 10
export const GROW_CEILING_GB = 100

export type GrowPlan =
  | { grow: true; fromGb: number; toGb: number }
  | { grow: false; reason: 'below_threshold' | 'at_ceiling' | 'unknown_size' }

/** Pure: the next size for a volume of `sizeGb` that is `pct` percent full. */
export function planVolumeGrow(sizeGb: number | null | undefined, pct: number | null | undefined): GrowPlan {
  if (!Number.isFinite(sizeGb) || !sizeGb || sizeGb <= 0) return { grow: false, reason: 'unknown_size' }
  if (!Number.isFinite(pct) || (pct as number) < GROW_AT_PCT) return { grow: false, reason: 'below_threshold' }
  if (sizeGb >= GROW_CEILING_GB) return { grow: false, reason: 'at_ceiling' }
  return { grow: true, fromGb: sizeGb, toGb: Math.min(sizeGb + GROW_STEP_GB, GROW_CEILING_GB) }
}
