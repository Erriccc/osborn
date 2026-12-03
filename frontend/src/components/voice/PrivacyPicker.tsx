'use client'

import { ModeChip } from './ApprovalPicker'

export type ProjectMode = 'incognito' | 'public'

// The project's privacy mode (#663, #688), saved on the agent per project folder. Incognito (the
// default) files nothing on GitHub; public lets follow-through file items recorded from now on.
const MODES: { value: ProjectMode; label: string; hint: string }[] = [
  { value: 'incognito', label: 'Incognito', hint: 'Default. Follow-through files nothing on GitHub, and the agent\'s own pushes, pull requests and issues are refused' },
  { value: 'public', label: 'Public', hint: 'Follow-through may file items recorded from now on to this project\'s repo (or its linked or default repo). The agent\'s own pushes and pull requests then go through your approval mode' },
]

export function PrivacyPicker({ mode, onChange }: { mode: ProjectMode; onChange: (m: ProjectMode) => void }) {
  return (
    <ModeChip modes={MODES} mode={mode} onChange={onChange} name="Privacy" warn="public"
      icon={<span className="hidden pane-md:inline text-[10px] uppercase tracking-wider text-gray-500">Privacy</span>} />
  )
}
