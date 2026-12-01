'use client'

import { SettingsRow, Switch } from './ui'
import { useAgentSetting } from '@/lib/use-agent-setting'
import type { AgentRequest } from '@/lib/agent-read'

// Cross-project recall (#657): off by default, so a session recalls only what was said in its own project.
// `locked` means the machine's OSBORN_CROSS_PROJECT_RECALL pins the value and this switch cannot change it.
interface RecallScopeState { on: boolean; locked: boolean }

export default function CrossProjectRecall({ request, ready = true }: { request: AgentRequest; ready?: boolean }) {
  const { state, error, busy, apply } = useAgentSetting<RecallScopeState>(request, 'recall-scope', ready)

  if (!state) return error ? <SettingsRow label="Recall across projects" sublabel={error} /> : null
  return (
    <>
      <SettingsRow label="Recall across projects"
        sublabel={state.locked
          ? `${state.on ? 'On' : 'Off'}: set by this machine's OSBORN_CROSS_PROJECT_RECALL, which this switch cannot change.`
          : state.on ? 'On. Recall can bring in what was said in your other projects.' : 'Off. Recall brings in only what was said in the project you are working in.'}>
        <Switch checked={state.on} disabled={busy || state.locked} label="Recall across projects" onChange={() => void apply({ on: !state.on })} />
      </SettingsRow>
      {error && <SettingsRow label="Not changed" sublabel={error} />}
    </>
  )
}
