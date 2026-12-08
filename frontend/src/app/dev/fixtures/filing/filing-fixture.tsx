'use client'

import { useMemo } from 'react'
import { useSearchParams } from 'next/navigation'
import ProjectFiling, { type ProjectFilingState } from '@/components/settings/ProjectFiling'
import { SettingsSection } from '@/components/settings/ui'
import type { AgentRequest } from '@/lib/agent-read'

// ?s=unlinked (no repo, confirm box) | offer (cloned origin offered) | linked-off | linked-on (default)
export function FilingFixture() {
  const s = useSearchParams().get('s') || 'linked-on'
  const request = useMemo<AgentRequest>(() => {
    let state: ProjectFilingState = s === 'unlinked' ? { on: false, dir: '/work/billing-api' }
      : s === 'offer' ? { on: false, offer: 'acme/billing-api', dir: '/work/billing-api' }
      : { on: s === 'linked-on', repo: 'acme/billing-api', via: 'link' as const, dir: '/work/billing-api' }
    return async (_path, init) => {
      const b = init?.body as { mode?: string; repo?: string } | undefined
      if (b?.repo) state = { ...state, on: true, repo: b.repo, via: 'link' as const }
      else if (b?.mode) state = { ...state, on: b.mode === 'public' }
      return { ok: true, status: 200, d: state }
    }
  }, [s])
  return (
    <main className="mx-auto max-w-2xl p-4">
      <SettingsSection title="Preferences" description="Defaults applied to every conversation.">
        <ProjectFiling request={request} />
      </SettingsSection>
    </main>
  )
}
