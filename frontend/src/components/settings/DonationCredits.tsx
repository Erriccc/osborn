'use client'

import { useState } from 'react'
import { SettingsRow, inputClass, secondaryClass } from './ui'
import { useAgentSetting } from '@/lib/use-agent-setting'
import type { AgentRequest } from '@/lib/agent-read'

// Donation credits (#565): where a sponsor's credit sits and went, and a way to set unallocated credit aside for a route.
// Modelled on CrossProjectRecall / ProjectFiling (Settings → Preferences rows). GET and POST /credits through useAgentSetting.
// Credits come in only through the payment webhook, so a log with no donations shows nothing. A set-aside is final (no release
// entry exists), so the button asks twice and names the amount and the place.
interface Donation { id: string; donor: string; cents: number; remaining: number; allocated: Record<string, number>; spent: { run: string; issue?: number; cents: number; route?: string }[]; refunded: number; expired: boolean }
interface CreditsState { balance: number; allocated: Record<string, number>; donations: Donation[]; errors: string[] }

// Mirrors BASE_ROUTES and the `upstream:owner/name` rule in agent/src/credit-ledger.ts (the frontend cannot import agent code); the agent refuses anything else.
const ROUTES: [string, string][] = [['project', 'This project'], ['environment', 'A dev environment']]
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`
const routeName = (r: string) => ROUTES.find(([v]) => v === r)?.[1] ?? r.replace('upstream:', 'Upstream ')

export default function DonationCredits({ request, ready = true }: { request: AgentRequest; ready?: boolean }) {
  const { state, error, busy, apply } = useAgentSetting<CreditsState>(request, 'credits', ready)
  const [route, setRoute] = useState('project')
  const [upstream, setUpstream] = useState('')
  const [armed, setArmed] = useState<string | null>(null)

  if (!state) return error ? <SettingsRow label="Donation credits" sublabel={error} /> : null
  if (!state.donations.length && !state.errors.length) return null

  const target = route === 'upstream' ? `upstream:${upstream.trim()}` : route
  const pick = (id: string) => { setRoute(id); setArmed(null) }
  const setAside = async (d: Donation) => {
    if (armed !== d.id) { setArmed(d.id); return }
    setArmed(null)
    await apply({ donation: d.id, route: target, cents: d.remaining })
  }

  return (
    <>
      <SettingsRow label="Donation credits"
        sublabel={`${money(state.balance)} not set aside${Object.keys(state.allocated).length ? '. Set aside: ' + Object.entries(state.allocated).map(([r, c]) => `${routeName(r)} ${money(c)}`).join(', ') : ''}.${state.errors.length ? ` ${state.errors.length} credit log line(s) were refused.` : ''}`} />
      <SettingsRow stacked label="Set aside for" sublabel="Moves a sponsor's unused credit to one place for good.">
        <div className="flex flex-col gap-2 sm:flex-row">
          <select aria-label="Route" value={route} onChange={(e) => pick(e.target.value)} className={inputClass}>
            {ROUTES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            <option value="upstream">An upstream project</option>
          </select>
          {route === 'upstream' && <input aria-label="Upstream repo" placeholder="owner/name" value={upstream} onChange={(e) => { setUpstream(e.target.value); setArmed(null) }} className={inputClass} />}
        </div>
      </SettingsRow>
      {state.donations.map((d) => {
        const spent = d.spent.reduce((n, s) => n + s.cents, 0)
        const set = Object.values(d.allocated).reduce((n, c) => n + c, 0)
        return (
          <SettingsRow key={d.id} label={`${d.donor}: ${money(d.cents)}`}
            sublabel={`${money(d.remaining)} unused, ${money(set)} set aside, ${money(spent)} spent${d.refunded ? `, ${money(d.refunded)} refunded` : ''}${d.expired ? ', expired' : ''}`}>
            {d.remaining > 0 && !d.expired && (
              <button type="button" className={secondaryClass} disabled={busy || (route === 'upstream' && !upstream.trim())} onClick={() => void setAside(d)}>
                {armed === d.id ? `Confirm: ${money(d.remaining)} to ${routeName(target)}` : 'Set aside'}
              </button>
            )}
          </SettingsRow>
        )
      })}
      {error && <SettingsRow label="Not changed" sublabel={error} />}
    </>
  )
}
