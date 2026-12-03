'use client'

import { useState } from 'react'
import { SettingsRow, inputClass, secondaryClass } from './ui'
import { useAgentSetting } from '@/lib/use-agent-setting'
import { agentError, UNREACHABLE, type AgentRequest } from '@/lib/agent-read'

// Donation credits (#565): where a sponsor's credit sits and went, and a way to set unallocated credit aside for a route.
// Modelled on CrossProjectRecall / ProjectFiling (Settings → Preferences rows). The ledger is read from GET /credits;
// "Set aside" posts /credits/allocate. Credits come in only through the payment webhook, so there is no pledge button.
interface Donation { id: string; donor: string; cents: number; remaining: number; allocated: Record<string, number>; spent: { run: string; issue?: number; cents: number; route?: string }[]; refunded: number; expired: boolean }
interface CreditsState { balance: number; allocated: Record<string, number>; donations: Donation[]; errors: string[] }

const ROUTES: [string, string][] = [['project', 'This project'], ['environment', 'A dev environment']]
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`
const routeName = (r: string) => ROUTES.find(([v]) => v === r)?.[1] ?? r.replace('upstream:', 'Upstream ')

export default function DonationCredits({ request, ready = true }: { request: AgentRequest; ready?: boolean }) {
  const { state, error, busy, apply } = useAgentSetting<CreditsState>(request, 'credits', ready)
  const [route, setRoute] = useState('project')
  const [upstream, setUpstream] = useState('')
  const [pickError, setPickError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  if (!state) return error ? <SettingsRow label="Donation credits" sublabel={error} /> : null
  if (!state.donations.length) return <SettingsRow label="Donation credits" sublabel="None yet. A sponsor's payment shows up here as credit you can set aside for this project, a dev environment or an upstream project." />

  const target = route === 'upstream' ? `upstream:${upstream.trim()}` : route
  const setAside = async (donation: string) => {
    setSaving(true); setPickError(null)
    try {
      const { ok, status, d } = await request('credits/allocate', { method: 'POST', body: { donation, route: target } })
      if (!ok) setPickError(agentError(status, d, UNREACHABLE))
      else await apply()
    } catch { setPickError(UNREACHABLE) } finally { setSaving(false) }
  }

  return (
    <>
      <SettingsRow label="Donation credits"
        sublabel={`${money(state.balance)} not set aside${Object.keys(state.allocated).length ? '. Set aside: ' + Object.entries(state.allocated).map(([r, c]) => `${routeName(r)} ${money(c)}`).join(', ') : ''}.`} />
      <SettingsRow stacked label="Set aside for" sublabel="Moves a sponsor's unused credit to one place; a run for that place can then spend it.">
        <div className="flex flex-col gap-2 sm:flex-row">
          <select aria-label="Route" value={route} onChange={(e) => setRoute(e.target.value)} className={inputClass}>
            {ROUTES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            <option value="upstream">An upstream project</option>
          </select>
          {route === 'upstream' && <input aria-label="Upstream repo" placeholder="owner/name" value={upstream} onChange={(e) => setUpstream(e.target.value)} className={inputClass} />}
        </div>
      </SettingsRow>
      {state.donations.map((d) => {
        const spent = d.spent.reduce((n, s) => n + s.cents, 0)
        const set = Object.values(d.allocated).reduce((n, c) => n + c, 0)
        return (
          <SettingsRow key={d.id} label={`${d.donor}: ${money(d.cents)}`}
            sublabel={`${money(d.remaining)} unused, ${money(set)} set aside, ${money(spent)} spent${d.refunded ? `, ${money(d.refunded)} refunded` : ''}${d.expired ? ', expired' : ''}`}>
            {d.remaining > 0 && !d.expired && (
              <button type="button" className={secondaryClass} disabled={busy || saving || (route === 'upstream' && !upstream.trim())} onClick={() => void setAside(d.id)}>Set aside</button>
            )}
          </SettingsRow>
        )
      })}
      {(pickError || error) && <SettingsRow label="Not changed" sublabel={pickError ?? error} />}
    </>
  )
}
