'use client'

import { useCallback, useEffect, useState } from 'react'
import { SettingsRow, Switch } from './ui'
import { agentError, UNREACHABLE, type AgentRequest } from '@/lib/agent-read'

// The focused project's GitHub filing (#685, #663): on/off and the repo it files to. The first "on" with no
// repo is the one-time confirmation, which also turns filing on. Held items (security-sounding, private)
// stay local whatever this says, and nothing here changes the repo's own visibility.
export interface ProjectFilingState { on: boolean; repo?: string; via?: 'origin' | 'link' | 'default'; dir?: string }

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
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
  const confirm = () => { if (REPO.test(repoInput.trim())) void apply({ repo: repoInput.trim() }) }
  return (
    <>
      <SettingsRow
        label={`File to GitHub: ${name}`}
        sublabel={state.repo
          ? `${state.on ? 'Follow-through items go to' : 'Off. Linked to'} ${state.repo}. Security-sensitive and private items are never filed publicly.`
          : 'Off. No repo is linked, so nothing is filed.'}>
        {state.repo && <Switch checked={state.on} disabled={busy} label={`File ${name} items to GitHub`} onChange={() => void apply({ mode: state.on ? 'incognito' : 'public' })} />}
      </SettingsRow>
      {!state.repo && (
        <SettingsRow stacked label="Confirm a repo" sublabel={`File ${name}'s items to this GitHub repo. Confirming turns filing on; you can turn it off here at any time.`}>
          <div className="flex gap-2">
            <input value={repoInput} onChange={(e) => setRepoInput(e.target.value)} placeholder="owner/name" aria-label="GitHub repo, owner/name"
              className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-2)] px-3 py-2 text-[13px] text-[var(--text-primary)]" />
            <button type="button" disabled={busy || !REPO.test(repoInput.trim())} onClick={confirm}
              className="rounded-lg bg-[var(--accent)] px-3 py-2 text-[13px] font-medium text-white disabled:opacity-50">Confirm</button>
          </div>
        </SettingsRow>
      )}
      {error && <SettingsRow label="Not changed" sublabel={error} />}
    </>
  )
}
