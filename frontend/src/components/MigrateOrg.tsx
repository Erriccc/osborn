'use client'

import { useEffect, useState } from 'react'
import { DORMANT_REASON, MIGRATION_STEPS, deleteOldGate, type StepId } from '@/lib/org-migration-steps'
import type { Backup, NameMap } from '@/lib/org-migration'

/**
 * Admin "Migrate org" stepper (#863, #507). Modelled on the roster card of /admin
 * (same surface, border and text tokens). Each step needs the one before it and a
 * confirm; the Fly tokens live only in this component's state and are sent per
 * request. Steps replicate..verify call /api/admin/migrate/fleet once per app (#862); cutover runs
 * backup -> dry-run plan -> commit through /api/admin/migrate/cutover. The same steps also run unattended
 * from the "org-migration" workflow (frontend/scripts/org-migration-runner.ts, #864).
 */

type Phase = 'idle' | 'running' | 'done' | 'error'
type StepState = { phase: Phase; msg?: string }

async function post(path: string, body: unknown): Promise<{ ok: boolean; status: number; data: any }> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) }
}

const KEEP = 'osborn-migrate-org'
const FLEET = '/api/admin/migrate/fleet'
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** migrate.py writes `src dst` per line (its nm_load reads them). */
function parseNamemap(raw: string): NameMap {
  const map: NameMap = {}
  for (const line of raw.trim().split('\n')) {
    const t = line.trim().split(/\s+/)
    if (t.length === 2) map[t[0]] = t[1]
  }
  return map
}

function dot(phase: Phase): string {
  if (phase === 'done') return 'var(--voice-speaking)'
  if (phase === 'error') return 'var(--voice-error)'
  if (phase === 'running') return 'var(--accent)'
  return 'var(--text-muted)'
}

export default function MigrateOrg() {
  const [open, setOpen] = useState(false)
  const [srcToken, setSrcToken] = useState('')
  const [dstToken, setDstToken] = useState('')
  const [expectOrg, setExpectOrg] = useState('')
  const [srcOrg, setSrcOrg] = useState('')
  const [states, setStates] = useState<Record<string, StepState>>({})
  const [namemap, setNamemap] = useState<NameMap>({})
  const [backup, setBackup] = useState<Backup | null>(null)
  const [cutoverAt, setCutoverAt] = useState<string | null>(null)

  // The rollback backup and the cutover time survive a reload; step states do not, so run the steps again after one.
  useEffect(() => {
    try {
      const kept = JSON.parse(localStorage.getItem(KEEP) || 'null')
      // A finished migration's backup must not seed the next one: drop it once the delete gate has opened (7 days after cutover). A backup with no cutover stays for the same 7 days: it may be the only rollback after a failed commit. The cutover time stays, or the Delete step would never open.
      if (deleteOldGate(kept?.cutoverAt ?? kept?.backup?.takenAt ?? null).open) {
        if (kept?.cutoverAt) setCutoverAt(kept.cutoverAt)
        else localStorage.removeItem(KEEP)
        return
      }
      if (kept?.backup) setBackup(kept.backup)
      if (kept?.cutoverAt) setCutoverAt(kept.cutoverAt)
    } catch {}
  }, [])
  useEffect(() => {
    if (backup || cutoverAt) localStorage.setItem(KEEP, JSON.stringify({ backup, cutoverAt }))
  }, [backup, cutoverAt])

  function dropBackup() {
    setBackup(null)
    localStorage.removeItem(KEEP)
  }

  const set = (id: StepId, s: StepState) => setStates((m) => ({ ...m, [id]: s }))
  const phaseOf = (id: StepId): Phase => states[id]?.phase ?? 'idle'

  async function run(id: StepId) {
    const step = MIGRATION_STEPS.find((s) => s.id === id)!
    if (!window.confirm(`${step.title}: ${step.detail}${step.destructive ? ' This changes live data.' : ''} Continue?`)) return
    set(id, { phase: 'running' })
    try {
      if (id === 'confirm') {
        set(id, { phase: 'done', msg: 'Confirmed' })
      } else if (id === 'cutover') {
        // A retry keeps the first backup: a new one would capture half-switched rows.
        let kept: Backup | null = backup
        const fresh = !kept
        if (!kept) {
          const b = await post('/api/admin/migrate/cutover', { action: 'backup' })
          if (!b.ok) throw new Error(b.data?.error || `Backup failed (HTTP ${b.status})`)
          kept = b.data.backup as Backup
          setBackup(kept)
        }
        const plan = await post('/api/admin/migrate/cutover', { action: 'plan', backup: kept, namemap })
        // A kept backup the server no longer validates (rotated key) can never be used; drop it so the step is not stuck.
        if (!plan.ok && plan.status === 409 && plan.data?.code === 'no-backup') dropBackup()
        if (!plan.ok) throw new Error(plan.data?.error || `Plan failed (HTTP ${plan.status})`)
        const n = plan.data.items?.length ?? 0
        const pools = plan.data.pool?.length ?? 0
        const skipped = plan.data.skipped?.length ?? 0
        if (!window.confirm(`Backed up ${kept.rows.length} rows. Flip ${n} users and ${pools} pool rows${skipped ? ` (${skipped} skipped: no new name)` : ''} to the new org?`)) {
          // A backup taken just now guards nothing yet; one from an earlier run may be the only rollback.
          if (fresh) dropBackup()
          set(id, { phase: 'idle', msg: fresh ? 'Nothing flipped' : 'Backup kept, nothing flipped' })
          return
        }
        const c = await post('/api/admin/migrate/cutover', { action: 'commit', backup: kept, namemap, expectOrg })
        if (!c.ok) {
          // A fresh backup refused before any write is spent. A kept one may be the only rollback after a partial flip, so it stays; a stale one is cleared by Restore backup.
          const code = c.status === 409 ? c.data?.code : null
          if (fresh && (code === 'backup-mismatch' || code === 'no-backup' || code === 'not-live')) dropBackup()
          else if (code === 'backup-mismatch') throw new Error(`${c.data?.error}. If any rows were flipped, use Restore backup to roll back; then run this step again.`)
          throw new Error(c.data?.error || `Cutover failed (HTTP ${c.status})`)
        }
        setCutoverAt((prev) => (prev && !deleteOldGate(prev).open ? prev : c.data.cutoverAt)) // a retry keeps its first time; a time whose gate already opened is an earlier migration's
        set(id, { phase: 'done', msg: `${c.data.applied.length} flipped, ${c.data.repaired.length} repaired, ${c.data.pool} pool rows` })
      } else if (id === 'replicate' || id === 'pull' || id === 'verify') {
        // One request per app: no call outlasts a proxy, a rerun skips what exists (the namemap keeps each pool app's new name).
        const tokens = { srcToken, dstToken }
        const list = await post(FLEET, { action: 'fleet', srcOrg: srcOrg.trim(), ...tokens })
        if (!list.ok) throw new Error(list.data?.error || `Fleet list failed (HTTP ${list.status})`)
        const apps: { app: string }[] = list.data.apps
        const map: NameMap = { ...namemap }
        const dstOf = (app: string) => map[app] ?? (/-pool-/.test(app) ? undefined : app.replace(/-n$/, '') + '-k')
        let ok = 0
        const problems: string[] = []
        for (let i = 0; i < apps.length; i++) {
          const app = apps[i].app
          set(id, { phase: 'running', msg: `${app} (${i + 1}/${apps.length})` })
          if (id === 'replicate') {
            const r = await post(FLEET, { action: 'replicate', app, dstApp: map[app], ...tokens })
            if (!r.ok) { problems.push(`${app}: ${r.data?.error || r.status}`); continue }
            map[app] = r.data.dst
            setNamemap({ ...map })
            ok++
          } else if (id === 'pull') {
            const dstApp = dstOf(app)
            if (!dstApp) { problems.push(`${app}: no new name, run Replicate`); continue }
            let r = await post(FLEET, { action: 'pull', app, dstApp, ...tokens })
            for (let n = 0; r.ok && r.data.status === 'running' && n < 360; n++) {
              await wait(10_000)
              r = await post(FLEET, { action: 'pullStatus', app, dstApp, ...tokens })
            }
            if (!r.ok || r.data.status === 'failed' || r.data.status === 'running') problems.push(`${app}: ${r.data?.reason || r.data?.error || 'not finished'}`)
            else if (r.data.status === 'ok' && !r.data.parity?.equal) problems.push(`${app}: ${r.data.parity?.src} sessions there, ${r.data.parity?.dst} here`)
            else if (r.data.status === 'skipped' && r.data.reason !== DORMANT_REASON) problems.push(`${app}: ${r.data.reason || 'not pulled'}`) // only a dormant machine has nothing to pull
            else ok++
          } else {
            const dstApp = dstOf(app)
            if (!dstApp) { problems.push(`${app}: no new name`); continue }
            const r = await post(FLEET, { action: 'parity', pairs: [{ src: app, dst: dstApp }], ...tokens })
            if (r.ok && r.data.pairs?.[0]?.replicated) ok++
            else problems.push(`${app}: not replicated`)
          }
        }
        setNamemap(map)
        const summary = `${ok} of ${apps.length} apps${problems.length ? `; ${problems.length} need a look: ${problems.slice(0, 3).join('; ')}` : ''}`
        set(id, { phase: problems.length ? 'error' : 'done', msg: summary })
      } else {
        const r = await post(`/api/admin/migrate/${id}`, { srcToken, dstToken, namemap })
        if (r.status === 404) {
          if (id === 'delete') {
            set(id, { phase: 'idle', msg: 'Not available on this build; delete the old org outside the app' })
            return
          }
          // No route on this build (#862): let the admin record that migrate.py did the step, so the later gates can open.
          if (!window.confirm(`${step.title} has no route on this build. Did you already run it with migrate.py? Mark it done?`)) {
            set(id, { phase: 'idle', msg: 'Not available on this build yet' })
            return
          }
          if (Object.keys(namemap).length === 0) {
            // The cutover skips every pool app without this map.
            const raw = window.prompt('Paste the contents of namemap.txt migrate.py wrote (one "old new" pair per line), or leave empty if there is none.') || ''
            setNamemap(parseNamemap(raw))
          }
          set(id, { phase: 'done', msg: 'Marked done (run outside the app)' })
          return
        }
        if (!r.ok) throw new Error(r.data?.error || `HTTP ${r.status}`)
        if (r.data?.namemap && typeof r.data.namemap === 'object') setNamemap(r.data.namemap)
        set(id, { phase: 'done', msg: typeof r.data?.summary === 'string' ? r.data.summary : 'Done' })
      }
    } catch (err) {
      set(id, { phase: 'error', msg: err instanceof Error ? err.message : 'Step failed' })
    }
  }

  async function restore() {
    if (!backup || !window.confirm('Put the backed-up rows back? Do this only if the cutover went wrong.')) return
    const r = await post('/api/admin/migrate/cutover', { action: 'restore', backup })
    if (!r.ok && r.status === 409 && r.data?.code === 'no-backup') dropBackup()
    if (r.ok) {
      // A rolled-back cutover must not open the delete gate or keep a spent backup.
      dropBackup()
      setCutoverAt(null)
    }
    set('cutover', { phase: r.ok ? 'idle' : 'error', msg: r.ok ? `Restored ${r.data.restored} rows` : r.data?.error || 'Restore failed' })
  }

  const gate = deleteOldGate(cutoverAt)
  const tokensReady = srcToken.length > 0 && dstToken.length > 0

  return (
    <section className="bg-[var(--surface)] border border-[var(--border-subtle)] rounded-2xl">
      <button
        onClick={() => setOpen((o) => !o)}
        className="w-full min-h-11 px-4 md:px-5 py-3 flex items-center justify-between text-left"
        aria-expanded={open}
      >
        <span className="text-[var(--text-primary)] text-[15px] font-semibold">Migrate org</span>
        <span className="text-[var(--text-secondary)] text-[13px]">{open ? 'Hide' : 'Show'}</span>
      </button>

      {open && (
        <div className="border-t border-[var(--border-subtle)] p-4 md:p-5 flex flex-col gap-4">
          <p className="text-[var(--text-secondary)] text-[13px]">
            Moves the fleet to a new Fly org one step at a time. Tokens stay in this page and are never stored.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {[
              { label: 'Source org token', value: srcToken, on: setSrcToken, type: 'password' },
              { label: 'Destination org token', value: dstToken, on: setDstToken, type: 'password' },
              { label: 'Source org slug', value: srcOrg, on: setSrcOrg, type: 'text' },
              { label: 'New org slug (live on this deploy)', value: expectOrg, on: setExpectOrg, type: 'text' },
            ].map((f) => (
              <label key={f.label} className="flex flex-col gap-1 min-w-0">
                <span className="text-[var(--text-muted)] text-[10px] uppercase tracking-wider">{f.label}</span>
                <input
                  type={f.type}
                  value={f.value}
                  onChange={(e) => f.on(e.target.value)}
                  autoComplete="off"
                  className="h-11 px-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--background)] text-[var(--text-primary)] text-[13px] font-mono min-w-0"
                />
              </label>
            ))}
          </div>

          <ol className="flex flex-col gap-2">
            {MIGRATION_STEPS.map((step, i) => {
              const prev = i === 0 ? 'done' : phaseOf(MIGRATION_STEPS[i - 1].id)
              const phase = phaseOf(step.id)
              const fleet = ['image', 'replicate', 'pull', 'verify'].includes(step.id)
              const blocked =
                prev !== 'done' ||
                phase === 'running' ||
                (fleet && (!tokensReady || (step.id !== 'image' && !srcOrg.trim()))) ||
                (step.id === 'cutover' && !expectOrg.trim()) ||
                (step.id === 'delete' && !gate.open)
              const msg =
                step.id === 'delete' && !gate.open
                  ? gate.opensAt
                    ? `Opens ${new Date(gate.opensAt).toLocaleDateString()}`
                    : 'Opens 7 days after cutover'
                  : states[step.id]?.msg
              return (
                <li key={step.id} className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] px-3 py-2.5">
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ background: dot(phase) }} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="text-[var(--text-primary)] text-[13px] font-medium">
                      {i + 1}. {step.title}
                    </div>
                    <div className="text-[var(--text-secondary)] text-[12px]">{step.detail}</div>
                    {msg && (
                      <div className="text-[12px] mt-0.5 break-words" style={{ color: phase === 'error' ? 'var(--voice-error)' : 'var(--text-muted)' }}>
                        {msg}
                      </div>
                    )}
                  </div>
                  <button
                    onClick={() => run(step.id)}
                    disabled={blocked}
                    className="h-11 px-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--text-secondary)] text-[13px] font-medium hover:text-[var(--text-primary)] hover:bg-[var(--surface-raised)] transition-colors disabled:opacity-50 shrink-0"
                  >
                    {phase === 'running' ? 'Running…' : phase === 'done' ? 'Run again' : phase === 'error' ? 'Retry' : 'Run'}
                  </button>
                </li>
              )
            })}
          </ol>

          {backup && !gate.open && (
            <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--text-secondary)]">
              <span>Row backup taken {new Date(backup.takenAt).toLocaleString()} ({backup.rows.length} rows)</span>
              <button onClick={restore} className="h-11 px-4 rounded-lg text-[var(--voice-error)] font-medium hover:bg-[var(--surface-raised)] transition-colors">
                Restore backup
              </button>
              {!cutoverAt && (
                <button
                  onClick={() => window.confirm('Discard the backup? If any rows were flipped, it is the only way to roll back.') && dropBackup()}
                  className="h-11 px-4 rounded-lg font-medium hover:bg-[var(--surface-raised)] transition-colors">
                  Discard backup
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
