'use client'

import { useEffect, useState } from 'react'
import { MIGRATION_STEPS, type StepId } from '@/lib/org-migration-steps'
import type { Backup, NameMap } from '@/lib/org-migration'

/**
 * Admin "Migrate org" stepper (#863, #507). Modelled on the roster card of /admin
 * (same surface, border and text tokens). Each step needs the one before it and a
 * confirm. For now it covers confirm and cutover: backup -> dry-run plan -> commit
 * through /api/admin/migrate/cutover, with the name map pasted as JSON. The fleet
 * steps (image, replicate, pull, verify) and delete-old-org join when #862's routes land.
 * The row backup is kept in this browser (and downloadable) so a reload keeps rollback.
 */

const BACKUP_KEY = 'osborn-migrate-backup'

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

function dot(phase: Phase): string {
  if (phase === 'done') return 'var(--voice-speaking)'
  if (phase === 'error') return 'var(--voice-error)'
  if (phase === 'running') return 'var(--accent)'
  return 'var(--text-muted)'
}

export default function MigrateOrg() {
  const [open, setOpen] = useState(false)
  const [states, setStates] = useState<Record<string, StepState>>({})
  const [namemapText, setNamemapText] = useState('{}')
  const [backup, setBackup] = useState<Backup | null>(null)

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(BACKUP_KEY)
      if (saved) setBackup(JSON.parse(saved))
    } catch {}
  }, [])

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
        let namemap: NameMap
        try {
          namemap = JSON.parse(namemapText || '{}')
        } catch {
          throw new Error('The name map is not valid JSON')
        }
        // Keep the first backup: a retry after a half-done flip must not replace the good rows with half-switched ones.
        let held = backup
        if (!held) {
          const b = await post('/api/admin/migrate/cutover', { action: 'backup' })
          if (!b.ok) throw new Error(b.data?.error || `Backup failed (HTTP ${b.status})`)
          held = b.data.backup as Backup
          setBackup(held)
          try { window.localStorage.setItem(BACKUP_KEY, JSON.stringify(held)) } catch {}
        }
        const plan = await post('/api/admin/migrate/cutover', { action: 'plan', backup: held, namemap })
        if (!plan.ok) throw new Error(plan.data?.error || `Plan failed (HTTP ${plan.status})`)
        const n = plan.data.items?.length ?? 0
        const skipped = plan.data.skipped?.length ?? 0
        const pools = plan.data.pool?.length ?? 0
        if (!window.confirm(`Backed up ${held.rows.length} rows. Flip ${n} users and ${pools} pool apps${skipped ? ` (${skipped} skipped)` : ''} to the new org?`)) {
          set(id, { phase: 'idle', msg: 'Backup kept, nothing flipped' })
          return
        }
        const c = await post('/api/admin/migrate/cutover', { action: 'commit', backup: held, namemap })
        if (!c.ok) throw new Error(c.data?.error || `Cutover failed (HTTP ${c.status})`)
        set(id, { phase: 'done', msg: `${c.data.applied.length} flipped, ${c.data.repaired.length} repaired` })
      }
    } catch (err) {
      set(id, { phase: 'error', msg: err instanceof Error ? err.message : 'Step failed' })
    }
  }

  async function restore() {
    if (!backup || !window.confirm('Put the backed-up rows back? Do this only if the cutover went wrong.')) return
    const r = await post('/api/admin/migrate/cutover', { action: 'restore', backup })
    set('cutover', { phase: r.ok ? 'idle' : 'error', msg: r.ok ? `Restored ${r.data.restored} rows` : r.data?.error || 'Restore failed' })
    if (r.ok) {
      setBackup(null)
      try { window.localStorage.removeItem(BACKUP_KEY) } catch {}
    }
  }

  function download() {
    if (!backup) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `osborn-migrate-backup-${backup.takenAt.slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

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
            Flips the user and pool pointers to the new Fly org once the new apps exist. The fleet copy steps arrive with #862.
          </p>
          <label className="flex flex-col gap-1 min-w-0">
            <span className="text-[var(--text-muted)] text-[10px] uppercase tracking-wider">Name map (old app to new app, JSON)</span>
            <textarea
              value={namemapText}
              onChange={(e) => setNamemapText(e.target.value)}
              rows={3}
              spellCheck={false}
              className="px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--background)] text-[var(--text-primary)] text-[13px] font-mono min-w-0"
            />
          </label>

          <ol className="flex flex-col gap-2">
            {MIGRATION_STEPS.map((step, i) => {
              const prev = i === 0 ? 'done' : phaseOf(MIGRATION_STEPS[i - 1].id)
              const phase = phaseOf(step.id)
              const blocked = prev !== 'done' || phase === 'running'
              const msg = states[step.id]?.msg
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

          {backup && (
            <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--text-secondary)]">
              <span>Row backup taken {new Date(backup.takenAt).toLocaleString()} ({backup.rows.length} rows)</span>
              <button onClick={download} className="h-11 px-4 rounded-lg text-[var(--text-secondary)] font-medium hover:bg-[var(--surface-raised)] transition-colors">
                Download
              </button>
              <button onClick={restore} className="h-11 px-4 rounded-lg text-[var(--voice-error)] font-medium hover:bg-[var(--surface-raised)] transition-colors">
                Restore backup
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
