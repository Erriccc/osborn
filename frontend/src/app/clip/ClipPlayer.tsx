'use client'

import { useEffect, useState } from 'react'
import { decodeClip, type ClipMoment } from '@/lib/moment-clip'
import type { MomentKind } from '@/lib/key-moments'

const TITLE: Record<MomentKind, string> = { verdict: 'Verdict', blocked: 'Blocked', result: 'Result', file: 'File', decision: 'Decision', compaction: 'Compacted' }
const DOT: Record<MomentKind, string> = { verdict: 'bg-emerald-400', blocked: 'bg-red-400', result: 'bg-sky-400', file: 'bg-amber-400', decision: 'bg-violet-400', compaction: 'bg-gray-400' }
const STEP_MS = 1600

/** Plays the moments one by one; with reduced motion, or on Skip to end, shows them all. */
export default function ClipPlayer() {
  const [moments, setMoments] = useState<ClipMoment[] | null>(null)
  const [shown, setShown] = useState(0)
  const [playing, setPlaying] = useState(true)

  useEffect(() => {
    const read = () => {
      const m = decodeClip(window.location.hash)
      setMoments(m)
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      setShown(still ? m.length : 0)
      setPlaying(!still)
    }
    read()
    window.addEventListener('hashchange', read)
    return () => window.removeEventListener('hashchange', read)
  }, [])

  const total = moments?.length ?? 0
  useEffect(() => {
    if (!playing || shown >= total) return
    const t = setTimeout(() => setShown(s => s + 1), shown === 0 ? 400 : STEP_MS)
    return () => clearTimeout(t)
  }, [playing, shown, total])

  if (moments === null) return null
  if (!moments.length) return <p className="text-sm text-[var(--text-muted)]">This clip is empty or the link is incomplete.</p>

  const done = shown >= total
  const btn = 'px-3 py-1 rounded-full border border-[var(--border-subtle)] text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
  return (
    <div>
      <ol className="relative border-l border-[var(--border-subtle)] ml-2 space-y-4" aria-live="polite">
        {moments.slice(0, shown).map((m, i) => (
          <li key={i} className="pl-5 relative">
            <span className={`absolute -left-[5px] top-1.5 w-2.5 h-2.5 rounded-full ${DOT[m.kind]}`} />
            <div className="text-[11px] uppercase tracking-wide text-[var(--text-muted)]">{TITLE[m.kind]}{m.at > 0 ? ` · ${new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}</div>
            <div className="text-[15px] text-[var(--text-primary)]">{m.label}</div>
          </li>
        ))}
      </ol>
      <div className="mt-6 flex gap-2">
        {!done && <button className={btn} onClick={() => setPlaying(p => !p)}>{playing ? 'Pause' : 'Play'}</button>}
        {!done && <button className={btn} onClick={() => { setShown(total); setPlaying(false) }}>Skip to end</button>}
        {done && <button className={btn} onClick={() => { setShown(0); setPlaying(true) }}>Replay</button>}
      </div>
    </div>
  )
}
