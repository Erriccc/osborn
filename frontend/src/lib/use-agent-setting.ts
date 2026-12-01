'use client'

import { useCallback, useEffect, useState } from 'react'
import { agentError, UNREACHABLE, type AgentRequest } from './agent-read'

/** A Settings row backed by one agent route: GET once `ready`, `apply(body)` POSTs a change; the route answers the new state. */
export function useAgentSetting<T>(request: AgentRequest, path: string, ready: boolean) {
  const [state, setState] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const apply = useCallback(async (body?: Record<string, unknown>) => {
    setBusy(true)
    try {
      const { ok, status, d } = await request(path, body ? { method: 'POST', body } : {})
      if (ok) { setState(d as T); setError(null) } else setError(agentError(status, d, UNREACHABLE))
    } catch { setError(UNREACHABLE) } finally { setBusy(false) }
  }, [request, path])
  useEffect(() => { if (ready) void apply() }, [ready, apply])
  return { state, error, busy, apply }
}
