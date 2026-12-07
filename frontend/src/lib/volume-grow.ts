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
  // The filesystem must show at least 88% of the volume (GB/GiB gap about 7%, plus filesystem overhead): a grow step is 10 GB, so
  // a fixed share of the volume would let a grow that has not reached the filesystem look current at the larger sizes.
  if (!Number.isFinite(fsGb) || (fsGb as number) < sizeGb * 0.88) return { grow: false, reason: 'pending_resize' }
  return { grow: true, fromGb: sizeGb, toGb: Math.min(sizeGb + GROW_STEP_GB, GROW_CEILING_GB) }
}
