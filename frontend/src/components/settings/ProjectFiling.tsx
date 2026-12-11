'use client'

import { useState } from 'react'
import { SettingsRow, Switch, inputClass, primaryClass } from './ui'
import { useAgentSetting } from '@/lib/use-agent-setting'
import type { AgentRequest } from '@/lib/agent-read'

// The focused project's GitHub filing (#685, #663): on/off and the repo it files to. The first "on" with no
// repo is the one-time confirmation, which also turns filing on. What a public repo may receive is the
// follow-through route's rule (`mayFile`); nothing here changes the repo's own visibility.
export interface ProjectFilingState { on: boolean; repo?: string; offer?: string; via?: 'origin' | 'link' | 'default'; dir?: string; blocked?: 'no-key' }

const projectName = (dir?: string) => dir?.split('/').filter(Boolean).pop() || 'this project'

export default function ProjectFiling({ request, ready = true }: { request: AgentRequest; ready?: boolean }) {
  const { state, error, busy, apply } = useAgentSetting<ProjectFilingState>(request, 'project-filing', ready)
  const [repoInput, setRepoInput] = useState('')

  if (!state) return error ? <SettingsRow label="GitHub filing" sublabel={error} /> : null
  const name = projectName(state.dir)
  const confirm = () => void apply({ repo: repoInput.trim() || state.offer || '' })
  // issue-gate.ts: public allows a push to any remote; a pull request only on the folder's own github.com origin. A saved link
  // does not show whether the folder has one, so the wording never promises a pull request.
  const ships = "On also lets the agent push, through your approval mode; a pull request also needs the folder's own GitHub origin."

  return (
    <>
      <SettingsRow
        label={`File to GitHub: ${name}`}
        sublabel={state.repo
          ? `${state.on ? (state.blocked ? 'On, but nothing is filed until the agent has a model to run the issue filter on (a Claude login or an API key). Linked to' : 'Follow-through items go to') : 'Off. Linked to'} ${state.repo}. On a public repo only what you asked for out loud is filed, and anything security-related is held. ${ships}`
          : state.on ? `On, but no repo is linked, so nothing is filed. ${ships}` : 'Off. No repo is linked, so nothing is filed.'}>
        {(state.repo || state.on) && <Switch checked={state.on} disabled={busy} label={`File ${name} items to GitHub`} onChange={() => void apply({ mode: state.on ? 'incognito' : 'public' })} />}
      </SettingsRow>
      {!state.repo && (
        <SettingsRow stacked label="Confirm a repo" sublabel={`${state.offer ? `This folder was cloned from ${state.offer}. Confirm it, or enter another repo, to file ${name}'s items there. ` : `File ${name}'s items to this GitHub repo. `}Confirming turns filing on; you can turn it off here at any time.`}>
          <div className="flex gap-2">
            <input value={repoInput} onChange={(e) => setRepoInput(e.target.value)} placeholder={state.offer ?? 'owner/name'} aria-label="GitHub repo, owner/name"
              className={`${inputClass} min-w-0 flex-1`} />
            <button type="button" disabled={busy || !(repoInput.trim() || state.offer)} onClick={confirm} className={primaryClass}>Confirm</button>
          </div>
        </SettingsRow>
      )}
      {error && <SettingsRow label="Not changed" sublabel={error} />}
    </>
  )
}
