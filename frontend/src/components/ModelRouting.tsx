'use client'

import { useCallback, useState } from 'react'
import { FORCEABLE_PROVIDERS, isPartialRollout } from '@/lib/admin-secrets'

/**
 * Admin → model routing. Sets the provider keys and the model every machine
 * runs on, fleet-wide or for one user, through /api/admin/secrets.
 *
 * Two things this deliberately makes visible rather than hiding:
 *  • Stopped machines cannot be written to (the endpoint lives on the agent),
 *    so "wake sleeping machines" is an explicit opt-in and skipped machines are
 *    reported by name. A half-applied fleet must never look like a finished one.
 *  • Provider precedence is a ladder (Claude → Anthropic key → z.ai → OpenRouter),
 *    so "pin" exists: without it you could only reach a lower tier by deleting
 *    the credentials above it.
 *
 * Values typed here are sent once and never read back — the status readout
 * shows masked credentials only (the model/provider fields are not secrets and
 * are shown in full).
 */

type Scope = { label: string; id: string | null }

// Built from the shared constant so the dropdown can never offer a tier the
// agent would reject (the route validates against the same list).
const PROVIDER_LABELS: Record<(typeof FORCEABLE_PROVIDERS)[number], string> = {
  claude: 'Claude subscription',
  anthropic: 'Anthropic API key',
  zai: 'z.ai house pass',
  openrouter: 'OpenRouter',
}
// 'keep' is the default and sends nothing; '' explicitly CLEARS the pin back to
// the auto ladder. Without the distinction a select (which always has a value)
// could never express "leave this alone", so either every Apply reset the pin or
// — as first written — the pin could never be cleared at all.
const KEEP = 'keep'
const PROVIDERS = [
  { value: KEEP, label: 'Leave provider unchanged' },
  { value: '', label: 'Auto — clear the pin (first tier with a key)' },
  ...FORCEABLE_PROVIDERS.map((p) => ({ value: p as string, label: PROVIDER_LABELS[p] })),
]

type MachineResult = {
  user_id: string
  sandbox_id: string | null
  status: string
  provider?: string | null
  reason?: string | null
  note?: string | null
  restart_scheduled?: boolean
}

export default function ModelRouting({ users }: { users: { id: string; email: string | null }[] }) {
  const [open, setOpen] = useState(false)
  const [scopeId, setScopeId] = useState<string>('')      // '' = whole fleet
  const [provider, setProvider] = useState<string>(KEEP)
  const [model, setModel] = useState('')
  const [anthropicKey, setAnthropicKey] = useState('')
  const [openRouterKey, setOpenRouterKey] = useState('')
  const [wakeSleeping, setWakeSleeping] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<{ tally: Record<string, number>; results: MachineResult[]; keys: string[] } | null>(null)

  const emailFor = useCallback(
    (id: string) => users.find((u) => u.id === id)?.email ?? id.slice(0, 8),
    [users],
  )

  // Only fields the operator actually filled are sent. A blank field means
  // "leave this alone", NOT "clear it" — clearing is the explicit Clear button,
  // because an accidental empty submit must not wipe the fleet's keys.
  const buildValues = useCallback((clear?: 'ANTHROPIC_API_KEY' | 'OPENROUTER_API_KEY') => {
    if (clear) return { [clear]: '' }
    const v: Record<string, string> = {}
    if (provider !== KEEP) v.OSBORN_FORCE_PROVIDER = provider   // '' clears the pin
    if (model.trim() !== '') v.OSBORN_FALLBACK_MODEL = model.trim()
    if (anthropicKey.trim() !== '') v.ANTHROPIC_API_KEY = anthropicKey.trim()
    if (openRouterKey.trim() !== '') v.OPENROUTER_API_KEY = openRouterKey.trim()
    return v
  }, [provider, model, anthropicKey, openRouterKey])

  const apply = useCallback(async (clear?: 'ANTHROPIC_API_KEY' | 'OPENROUTER_API_KEY') => {
    const values = buildValues(clear)
    if (Object.keys(values).length === 0) {
      setError('Nothing to apply — set a provider, a model, or a key first.')
      return
    }
    const target = scopeId ? `${emailFor(scopeId)}'s machine` : 'EVERY machine in the fleet'
    const what = clear ? `clear ${clear}` : `set ${Object.keys(values).join(', ')}`
    if (!window.confirm(`Apply "${what}" to ${target}?\n\nRunning machines switch provider immediately and restart their session before the next turn.`)) return

    setBusy(true); setError(null); setResults(null)
    try {
      const res = await fetch('/api/admin/secrets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values, userIds: scopeId ? [scopeId] : undefined, wakeSleeping }),
        // A routing write is an in-place Fly replacement with a 300s settle gate,
        // ~40-65s per machine, six at a time — a 31-machine fleet is minutes. The
        // old conditional budget keyed off wakeSleeping, which is about
        // credentials, so the ordinary routing path aborted at 60s and reported a
        // timeout for writes that were in fact still landing.
        signal: AbortSignal.timeout(600_000),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) { setError((body?.error as string) || `HTTP ${res.status}`); return }
      setResults({ tally: body.tally ?? {}, results: body.results ?? [], keys: body.keys ?? [] })
      // Credentials are never kept in component state after a successful write.
      setAnthropicKey(''); setOpenRouterKey('')
    } catch (err) {
      const aborted = err instanceof DOMException && err.name === 'TimeoutError'
      setError(aborted ? 'Timed out — some machines may still have been written. Re-check before retrying.' : 'Request failed')
    } finally {
      setBusy(false)
    }
  }, [buildValues, scopeId, wakeSleeping, emailFor])

  const field = 'h-11 px-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--background)] text-[var(--text-primary)] text-[13px] w-full'
  const label = 'text-[var(--text-secondary)] text-[12px] font-medium'

  return (
    <div className="bg-[var(--surface)] border border-[var(--border-subtle)] rounded-2xl p-5 flex flex-col gap-4">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center justify-between gap-4 text-left">
        <div>
          <h2 className="text-[var(--text-primary)] text-[15px] font-semibold">Model routing &amp; keys</h2>
          <p className="text-[var(--text-secondary)] text-[12px] mt-0.5">
            Provider, model and API keys across the fleet
          </p>
        </div>
        <span className="text-[var(--text-muted)] text-[12px]">{open ? 'Hide' : 'Open'}</span>
      </button>

      {open && (
        <div className="flex flex-col gap-4 pt-1">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <span className={label}>Apply to</span>
              <select value={scopeId} onChange={(e) => setScopeId(e.target.value)} className={field}>
                <option value="">Every machine that exists now ({users.length} users)</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.email ?? u.id.slice(0, 8)}</option>)}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className={label}>Provider</span>
              <select value={provider} onChange={(e) => setProvider(e.target.value)} className={field}>
                {PROVIDERS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </div>

            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <span className={label}>OpenRouter model</span>
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="leave blank to keep the current model"
                className={field}
                spellCheck={false}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className={label}>Anthropic API key</span>
              <input
                type="password" autoComplete="off" value={anthropicKey}
                onChange={(e) => setAnthropicKey(e.target.value)}
                placeholder="leave blank to keep current" className={field} spellCheck={false}
              />
              <button onClick={() => apply('ANTHROPIC_API_KEY')} disabled={busy}
                className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] text-left">
                Clear this key everywhere in scope
              </button>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className={label}>OpenRouter API key</span>
              <input
                type="password" autoComplete="off" value={openRouterKey}
                onChange={(e) => setOpenRouterKey(e.target.value)}
                placeholder="leave blank to keep current" className={field} spellCheck={false}
              />
              <button onClick={() => apply('OPENROUTER_API_KEY')} disabled={busy}
                className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] text-left">
                Clear this key everywhere in scope
              </button>
            </div>
          </div>

          <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
            Keys are written through each agent and take effect immediately. Provider and model
            go to the machine config instead — only a holder of the Fly token can set them, so a
            user cannot point their own machine at an expensive model. Those are written to
            stopped machines only (writing one in place would end a live session) and take effect
            the next time that machine starts. A fleet write covers the machines that exist right
            now: a machine created later, or claimed from the pool, boots unpinned until it is
            written again.
          </p>
          <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
            <input type="checkbox" checked={wakeSleeping} onChange={(e) => setWakeSleeping(e.target.checked)} />
            Also start sleeping machines to write keys (they bill while awake; otherwise they are skipped and keep their old keys)
          </label>

          <div className="flex items-center gap-2">
            <button
              onClick={() => apply()}
              disabled={busy}
              className="h-11 px-5 rounded-xl font-semibold text-[14px] bg-[var(--accent)] text-[var(--background)] transition-all duration-150 active:scale-[0.98] disabled:opacity-60"
            >
              {busy ? 'Applying…' : 'Apply'}
            </button>
            {error && <span className="text-[12px] text-[#c4756b]">{error}</span>}
          </div>

          {results && (
            <div className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-3">
              <p className="text-[var(--text-secondary)] text-[12px]">
                Wrote {results.keys.join(', ') || '—'} ·{' '}
                {Object.entries(results.tally).map(([k, n]) => `${n} ${k}`).join(' · ')}
              </p>
              {isPartialRollout(results.tally) && (
                <p className="text-[12px] text-[#c4756b]">
                  Not every machine took the change — the ones below that are not “applied” still hold their
                  previous keys. Re-run with “start sleeping machines”, or they pick it up when they next boot.
                </p>
              )}
              <div className="flex flex-col gap-1 max-h-56 overflow-auto">
                {results.results.map((r) => (
                  <div key={r.user_id} className="flex items-center justify-between gap-3 text-[12px]">
                    <span className="text-[var(--text-secondary)] truncate">{emailFor(r.user_id)}</span>
                    <span className={r.status.startsWith('applied') ? 'text-[#6faf8f]' : r.status.startsWith('skipped') ? 'text-[var(--text-muted)]' : 'text-[#c4756b]'}>
                      {r.status}
                      {r.provider ? ` → ${r.provider}` : ''}
                      {r.note ? ` · ${r.note}` : ''}
                      {r.reason ? ` (${r.reason})` : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
