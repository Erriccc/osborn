'use client'

import { useEffect, useState } from 'react'
import { decodeClip, type ClipMoment } from '@/lib/moment-clip'
import { KIND_DOT, KIND_TITLE, momentTime } from '@/lib/key-moments'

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
            <span className={`absolute -left-[5px] top-1.5 w-2.5 h-2.5 rounded-full ${KIND_DOT[m.kind]}`} />
            <div className="text-[11px] uppercase tracking-wide text-[var(--text-muted)]">{KIND_TITLE[m.kind]}{momentTime(m.at) ? ` · ${momentTime(m.at)}` : ''}</div>
            <div className="text-[15px] text-[var(--text-primary)]">{m.label}</div>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-[13px] text-[var(--text-secondary)] border border-[var(--border-subtle)] rounded-lg px-3 py-2">This text comes from the link. Voice Native did not write or verify it.</p>
      <div className="mt-4 flex gap-2">
        {!done && <button className={btn} onClick={() => setPlaying(p => !p)}>{playing ? 'Pause' : 'Play'}</button>}
        {!done && <button className={btn} onClick={() => { setShown(total); setPlaying(false) }}>Skip to end</button>}
        {done && <button className={btn} onClick={() => { setShown(0); setPlaying(true) }}>Replay</button>}
      </div>
    </div>
  )
}
