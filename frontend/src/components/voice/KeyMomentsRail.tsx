'use client'

import { useMemo, type RefObject } from 'react'
import CopyButton from '@/components/CopyButton'
import { clip } from '@/lib/outputs-model'
import type { ChatMessage } from './shared'
import { checkpointAt, deriveMoments, momentLine, momentsMarkdown, encodeMoments, momentsPost, postIntentUrl, stepMoment, thinForRail, type FileRestoreState, type KeyMoment, type MomentKind, type PromptCheckpoint } from '@/lib/key-moments'

const DOT: Record<MomentKind, string> = {
  verdict: 'bg-emerald-400', blocked: 'bg-red-400', result: 'bg-sky-400',
  file: 'bg-amber-400', decision: 'bg-violet-400', compaction: 'bg-gray-400',
}

type RestoreStep = (step: 'preview' | 'confirm' | 'close', checkpointId: string) => void

/** The file-restore step in a replay: say what would change, and restore only on a click on the confirm button. */
function RestorePanel({ checkpointId, prompt, state, onStep }: { checkpointId: string; prompt: string; state: FileRestoreState | null | undefined; onStep: RestoreStep }) {
  const mine = state?.checkpointId === checkpointId ? state : null
  const btn = 'px-2 py-0.5 rounded-full border border-amber-400/60 text-amber-400 hover:bg-amber-400/10 disabled:opacity-40'
  return (
    <div className="mt-1 max-w-sm rounded-lg bg-surface-2 border border-amber-400/50 text-xs text-ink shadow-lg px-3 py-2" role="group" aria-label="Restore files">
      {mine?.phase === 'previewing' && <span>Checking what would change…</span>}
      {mine?.phase === 'restoring' && <span>Restoring files…</span>}
      {mine?.phase === 'confirm' && (<div>
        <div className="mb-1">{mine.files?.length ? <>Restoring to before “{prompt}” changes {mine.files.length} file{mine.files.length === 1 ? '' : 's'} (+{mine.insertions ?? 0} −{mine.deletions ?? 0}). Changes made by shell commands are not restored. It cannot be undone.</> : `No files changed since “${prompt}”. Nothing to restore.`}</div>
        {!!mine.files?.length && <ul className="mb-1 max-h-24 overflow-y-auto font-mono text-[11px] text-gray-400">{mine.files.map(f => <li key={f} className="truncate">{f}</li>)}</ul>}
        <div className="flex gap-2">
          {!!mine.files?.length && <button onClick={() => onStep('confirm', checkpointId)} className="px-2 py-0.5 rounded-full bg-red-500/80 text-white font-semibold hover:bg-red-500">Restore these files</button>}
          <button onClick={() => onStep('close', checkpointId)} className={btn}>Cancel</button>
        </div>
      </div>)}
      {mine?.phase === 'done' && <div className="flex items-center gap-2"><span>Restore finished{mine.skipped ? `, but ${mine.skipped} linked file${mine.skipped === 1 ? ' was' : 's were'} not restored` : ''} (changes made by shell commands are not restored). The chat is unchanged and the agent is told on your next message.</span><button onClick={() => onStep('close', checkpointId)} className={btn}>Close</button></div>}
      {mine?.phase === 'error' && <div className="flex items-center gap-2"><span className="text-red-400">{mine.error}</span><button onClick={() => onStep('close', checkpointId)} className={btn}>Close</button></div>}
    </div>
  )
}

/** `rows` are the rows the chat shows (memoised by the caller), in order. */
export function KeyMomentsRail({ rows, scrollRef, replayAt, onReplay, promptCheckpoints, fileRestore, onRestoreStep, canPostToX }: { canPostToX?: boolean; rows: ChatMessage[]; scrollRef: RefObject<HTMLElement>; replayAt: string | null; onReplay: (rowId: string | null) => void; promptCheckpoints?: PromptCheckpoint[]; fileRestore?: FileRestoreState | null; onRestoreStep?: RestoreStep }) {
  const moments = useMemo(() => deriveMoments(rows), [rows])
  const markdown = useMemo(() => momentsMarkdown(moments), [moments])
  const post = useMemo(() => momentsPost(moments), [moments])
  const token = useMemo(() => encodeMoments(moments), [moments])
  const restore = useMemo(() => (replayAt && onRestoreStep && promptCheckpoints?.length ? checkpointAt(rows, replayAt, promptCheckpoints) : null), [rows, replayAt, onRestoreStep, promptCheckpoints])
  if (!moments.length) return null

  const jump = (m: KeyMoment) => {
    if (replayAt) { onReplay(m.rowId); return }
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(m.rowId)}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.add('ring-1', 'ring-amber-400/60', 'rounded-md')
    setTimeout(() => el.classList.remove('ring-1', 'ring-amber-400/60', 'rounded-md'), 1600)
  }

  const prev = replayAt ? stepMoment(moments, rows, replayAt, -1) : null
  const next = replayAt ? stepMoment(moments, rows, replayAt, 1) : null
  const restorePrompt = restore ? clip(promptCheckpoints?.find(c => c.id === restore.checkpointId)?.text ?? '', 60) : ''
  const leave = () => { if (restore && fileRestore?.phase !== 'restoring') onRestoreStep?.('close', restore.checkpointId); onReplay(null) }

  return (<>
    {!replayAt && onRestoreStep && fileRestore && (fileRestore.phase === 'restoring' || fileRestore.phase === 'done' || fileRestore.phase === 'error') && (
      <div className="absolute top-2 left-1/2 -translate-x-1/2 z-20">
        <RestorePanel checkpointId={fileRestore.checkpointId} prompt={clip(promptCheckpoints?.find(c => c.id === fileRestore.checkpointId)?.text ?? '', 60)} state={fileRestore} onStep={onRestoreStep} />
      </div>
    )}
    {replayAt && (
      <div className="absolute top-2 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center">
      <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-surface-2 border border-amber-400/50 text-xs text-ink shadow-lg">
        <span>Replaying: {rows.findIndex(r => r.id === replayAt) + 1} of {rows.length} rows</span>
        <button disabled={!prev} onClick={() => prev && onReplay(prev.rowId)} aria-label="Previous moment" className="px-1 disabled:opacity-30">‹</button>
        <button disabled={!next} onClick={() => next && onReplay(next.rowId)} aria-label="Next moment" className="px-1 disabled:opacity-30">›</button>
        {restore && fileRestore?.checkpointId !== restore.checkpointId && <button onClick={() => onRestoreStep?.('preview', restore.checkpointId)} className="px-1 text-gray-300 hover:text-ink" title={`Put the project files back to how they were before “${restorePrompt}”`}>Restore files…</button>}
        <button onClick={leave} className="font-semibold text-amber-400">Back to live</button>
      </div>
      {restore && fileRestore?.checkpointId === restore.checkpointId && onRestoreStep && <RestorePanel checkpointId={restore.checkpointId} prompt={restorePrompt} state={fileRestore} onStep={onRestoreStep} />}
      </div>
    )}
    <div className="absolute right-1 top-44 bottom-4 w-5 z-10 hidden lg:flex flex-col items-center pointer-events-none" aria-label="Key moments">
      <CopyButton text={markdown} label="⧉" copiedLabel="✓" title="Copy key moments"
        className="pointer-events-auto mb-1 text-[10px] leading-none text-gray-400 hover:text-ink min-h-5 min-w-5" />
      {token && <CopyButton text={`${typeof window === 'undefined' ? '' : window.location.origin}/m?d=${token}`} label="🔗" copiedLabel="✓" title="Copy a link to a clip of the key moments (opens without signing in; from a local app it works on this machine only)"
        className="pointer-events-auto mb-1 text-[10px] leading-none text-gray-400 hover:text-ink min-h-5 min-w-5" />}
      <button onClick={() => onReplay(replayAt ? null : rows[rows.length - 1]?.id ?? null)} aria-pressed={!!replayAt}
        title={replayAt ? 'Back to live' : 'Replay: click a mark to see the conversation up to it'} aria-label="Replay key moments"
        className={`pointer-events-auto mb-1 text-[10px] leading-none min-h-5 min-w-5 ${replayAt ? 'text-amber-400' : 'text-gray-400 hover:text-ink'}`}>⏮</button>
      {post && canPostToX && (
        <a href={postIntentUrl(post)} target="_blank" rel="noopener noreferrer" title="Post key moments to X" aria-label="Post key moments to X"
          className="pointer-events-auto mb-1 text-[10px] font-semibold leading-none text-gray-400 hover:text-ink min-h-5 min-w-5 flex items-center justify-center">𝕏</a>
      )}
      <div className="relative flex-1 w-px bg-gray-700/60">
        {thinForRail(moments).map(m => (
          <button key={m.rowId} onClick={() => jump(m)} title={momentLine(m)} aria-label={momentLine(m)}
            style={{ top: `${m.pos * 100}%` }}
            className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 left-1/2 w-5 h-5 flex items-center justify-center group">
            <span className={`w-2 h-2 rounded-full ${m.rowId === replayAt ? 'ring-2 ring-amber-400 ' : ''}${DOT[m.kind]} group-hover:scale-150 transition-transform`} />
          </button>
        ))}
      </div>
    </div>
  </>)
}
