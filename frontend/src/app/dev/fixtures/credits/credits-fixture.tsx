'use client'

import { useMemo } from 'react'
import DonationCredits from '@/components/settings/DonationCredits'
import { SettingsSection } from '@/components/settings/ui'
import type { AgentRequest } from '@/lib/agent-read'

const state = {
  balance: 4000,
  allocated: { project: 1500, 'upstream:acme/billing-api': 500 },
  errors: [] as string[],
  donations: [
    { id: 'd1', donor: 'Sponsor A', cents: 5000, remaining: 2500, allocated: { project: 1500 }, spent: [{ run: 'r1', issue: 12, cents: 1000 }], refunded: 0, expired: false },
    { id: 'd2', donor: 'Sponsor B', cents: 2000, remaining: 1500, allocated: { 'upstream:acme/billing-api': 500 }, spent: [], refunded: 0, expired: false },
  ],
}

export function CreditsFixture() {
  const request = useMemo<AgentRequest>(() => async () => ({ ok: true, status: 200, d: state }), [])
  return (
    <main className="mx-auto max-w-2xl p-4">
      <SettingsSection title="Preferences" description="Defaults applied to every conversation.">
        <DonationCredits request={request} />
      </SettingsSection>
    </main>
  )
}
