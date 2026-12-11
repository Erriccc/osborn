'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { agentError, UNREACHABLE, type AgentRequest } from './agent-read'

/** A Settings row backed by one agent route: GET once `ready`, `apply(body)` POSTs a change; the route answers the new state (also returned; null on failure or when a newer request replaced it). */
export function useAgentSetting<T>(request: AgentRequest, path: string, ready: boolean) {
  const [state, setState] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)
  const apply = useCallback(async (body?: Record<string, unknown>): Promise<T | null> => {
    const mine = ++latest.current
    setBusy(true)
    try {
      const { ok, status, d } = await request(path, body ? { method: 'POST', body } : {})
      if (mine !== latest.current) return null // a newer request (another path or click) owns the state now
      if (ok) { setState(d as T); setError(null); return d as T }
      setError(agentError(status, d, UNREACHABLE))
    } catch { if (mine === latest.current) setError(UNREACHABLE) } finally { if (mine === latest.current) setBusy(false) }
    return null
  }, [request, path])
  useEffect(() => { if (ready) void apply() }, [ready, apply])
  return { state, error, busy, apply }
}
