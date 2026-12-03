import { useEffect, useState } from 'react'

/** Re-render every `ms` while `enabled`; no timer otherwise. */
export function useTick(ms: number, enabled = true) {
  const [, setN] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const id = setInterval(() => setN((n) => n + 1), ms)
    return () => clearInterval(id)
  }, [ms, enabled])
}
