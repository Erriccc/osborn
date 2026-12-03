// Auto-grow of a machine's Fly volume (#429): at 85% full, add 10 GB, up to a 100 GB ceiling.
// Fly volumes can be extended but never shrunk, so every step is capped and the caller logs it.

export const GROW_AT_PCT = 85
const GROW_STEP_GB = 10
const GROW_CEILING_GB = 100

type GrowPlan =
  | { grow: true; fromGb: number; toGb: number }
  | { grow: false; reason: 'below_threshold' | 'at_ceiling' | 'unknown_size' | 'pending_resize' }

/**
 * Pure: the next size for a volume of `sizeGb` that is `pct` percent full, its filesystem `fsGb` big.
 * A filesystem well short of the volume means the last extension has not reached it yet (Fly may need
 * a restart): `pct` is then stale, and growing again would climb to the ceiling without freeing space.
 */
export function planVolumeGrow(sizeGb: number | null | undefined, pct: number | null | undefined, fsGb: number | null | undefined): GrowPlan {
  if (!Number.isFinite(sizeGb) || !sizeGb || sizeGb <= 0) return { grow: false, reason: 'unknown_size' }
  if (!Number.isFinite(pct) || (pct as number) < GROW_AT_PCT) return { grow: false, reason: 'below_threshold' }
  if (sizeGb >= GROW_CEILING_GB) return { grow: false, reason: 'at_ceiling' }
  // Relative margin (20% of the volume, wider than the GB/GiB gap of about 7% plus filesystem overhead): Fly's size_gb and /health's totalGb may use different GB units.
  if (!Number.isFinite(fsGb) || sizeGb - (fsGb as number) > sizeGb * 0.2) return { grow: false, reason: 'pending_resize' }
  return { grow: true, fromGb: sizeGb, toGb: Math.min(sizeGb + GROW_STEP_GB, GROW_CEILING_GB) }
}
