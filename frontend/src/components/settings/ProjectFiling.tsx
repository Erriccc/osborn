'use client'

import { useCallback, useEffect, useState } from 'react'
import { SettingsRow, Switch, inputClass, primaryClass } from './ui'
import { agentError, UNREACHABLE, type AgentRequest } from '@/lib/agent-read'

// The focused project's GitHub filing (#685, #663): on/off and the repo it files to. The first "on" with no
// repo is the one-time confirmation, which also turns filing on. What a public repo may receive is the
// follow-through route's rule (`mayFile`); nothing here changes the repo's own visibility.
export interface ProjectFilingState { on: boolean; repo?: string; via?: 'origin' | 'link' | 'default'; dir?: string }

const projectName = (dir?: string) => dir?.split('/').filter(Boolean).pop() || 'this project'

export default function ProjectFiling({ request, ready = true }: { request: AgentRequest; ready?: boolean }) {
  const [state, setState] = useState<ProjectFilingState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [repoInput, setRepoInput] = useState('')

  const apply = useCallback(async (body?: Record<string, unknown>) => {
    setBusy(true)
    try {
      const { ok, status, d } = await request('project-filing', body ? { method: 'POST', body } : {})
      if (ok) { setState(d as ProjectFilingState); setError(null) } else setError(agentError(status, d, UNREACHABLE))
    } catch { setError(UNREACHABLE) } finally { setBusy(false) }
  }, [request])

  useEffect(() => { if (ready) void apply() }, [ready, apply])

  if (!state) return error ? <SettingsRow label="GitHub filing" sublabel={error} /> : null
  const name = projectName(state.dir)
  const confirm = () => void apply({ repo: repoInput.trim() })
  // issue-gate.ts: public allows a push to any remote; a pull request only on the folder's own github.com origin.
  const ships = state.via === 'origin' ? 'On also lets the agent push and open pull requests, each through your approval mode.' : 'On also lets the agent push, through your approval mode.'
  return (
    <>
      <SettingsRow
        label={`File to GitHub: ${name}`}
        sublabel={state.repo
          ? `${state.on ? 'Follow-through items go to' : 'Off. Linked to'} ${state.repo}. On a public repo only what you asked for out loud is filed, and anything security-related is held. ${ships}`
          : state.on ? `On, but no repo is linked, so nothing is filed. ${ships}` : 'Off. No repo is linked, so nothing is filed.'}>
        {(state.repo || state.on) && <Switch checked={state.on} disabled={busy} label={`File ${name} items to GitHub`} onChange={() => void apply({ mode: state.on ? 'incognito' : 'public' })} />}
      </SettingsRow>
      {!state.repo && (
        <SettingsRow stacked label="Confirm a repo" sublabel={`File ${name}'s items to this GitHub repo. Confirming turns filing on; you can turn it off here at any time.`}>
          <div className="flex gap-2">
            <input value={repoInput} onChange={(e) => setRepoInput(e.target.value)} placeholder="owner/name" aria-label="GitHub repo, owner/name"
              className={`${inputClass} min-w-0 flex-1`} />
            <button type="button" disabled={busy || !repoInput.trim()} onClick={confirm} className={primaryClass}>Confirm</button>
          </div>
        </SettingsRow>
      )}
      {error && <SettingsRow label="Not changed" sublabel={error} />}
    </>
  )
}
