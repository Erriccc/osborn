// Disk-space signal for /health (#429): a full volume must be visible before an update fails with ENOSPC.
import { statfsSync, existsSync } from 'node:fs'

export interface DiskHealth {
  path: string
  totalGb: number
  usedGb: number
  freeGb: number
  pct: number
  level: 'ok' | 'warn' | 'critical'
}

const DISK_WARN_PCT = 80
const DISK_CRITICAL_PCT = 90

const GB = 1024 ** 3
const round1 = (n: number) => Math.round(n * 10) / 10

/** Pure: block counts to the health block. `bavail` is what a non-root process may use. */
function diskHealthFromStat(path: string, s: { blocks: number; bfree: number; bavail: number; bsize: number }): DiskHealth {
  const total = s.blocks * s.bsize
  const used = (s.blocks - s.bfree) * s.bsize
  const free = s.bavail * s.bsize
  const pct = used + free > 0 ? Math.round((used / (used + free)) * 100) : 0
  const level = pct >= DISK_CRITICAL_PCT ? 'critical' : pct >= DISK_WARN_PCT ? 'warn' : 'ok'
  return { path, totalGb: round1(total / GB), usedGb: round1(used / GB), freeGb: round1(free / GB), pct, level }
}

/** The volume that holds the user's data: /workspace on a cloud machine, else `fallback`. Null when unreadable. */
export function readDiskHealth(fallback: string, statfs: typeof statfsSync = statfsSync): DiskHealth | null {
  const path = existsSync('/workspace') ? '/workspace' : fallback
  try {
    return diskHealthFromStat(path, statfs(path))
  } catch {
    return null
  }
}
