'use client'

// The project's backlog (#462) at the top of the Outputs drawer: what came up in this folder and is not finished.
// Modelled on the drawer's own sections (JustMade / Section: sticky 10px uppercase header, gray rows). Items come
// from the agent's /backlog route, which merges the folder's follow-through ledgers; nothing here leaves the machine.
import { useMemo, useState } from 'react'
import { usePanelData } from '../PanelDataContext'
import { agentRequest } from '@/lib/agent-read'
import { useAgentSetting } from '@/lib/use-agent-setting'
import { SECTION_HEADER } from './section-header'

type BacklogState = 'open' | 'in_progress' | 'done' | 'dismissed'
interface BacklogItem {
  key: string; text: string; state: BacklogState; handler?: 'session' | 'loop' | 'issue'; issueUrl?: string; source: 'explicit' | 'inferred'
}
interface BacklogReply { dir?: string; items: BacklogItem[] }

const LABEL: Record<BacklogState, string> = { open: 'Open', in_progress: 'In progress', done: 'Done', dismissed: 'Dismissed' }
const HANDLED: Record<string, string> = { session: 'in this session', loop: 'by an agent loop', issue: 'sent as an issue' }
const SHOWN = 8

export function Backlog({ active }: { active: boolean }) {
  const { agentUrl } = usePanelData()
  const request = useMemo(() => agentRequest(agentUrl), [agentUrl])
  const { state, error, busy, apply } = useAgentSetting<BacklogReply>(request, 'backlog', active && !!agentUrl)
  const [all, setAll] = useState(false)
  const errorLine = error ? <div className="px-3 py-1 text-[11px] text-red-400">Backlog: {error}</div> : null
  // An agent that predates /backlog, or is offline, shows nothing; a failed move shows its error.
  if (!state || state.items.length === 0) return null
  const live = state.items.filter((i) => i.state === 'open' || i.state === 'in_progress')
  const openCount = state.items.filter((i) => i.state === 'open').length
  const finished = state.items.length - live.length
  const rows = all ? state.items : live.slice(0, SHOWN)
  const name = state.dir?.split('/').filter(Boolean).pop()
  const move = (i: BacklogItem, to: BacklogState) => void apply({ key: i.key, state: to })
  return (
    <section aria-label="Backlog" data-testid="outputs-backlog">
      <div className={`${SECTION_HEADER} flex items-center gap-2`}
        title="Kept on this machine. In public mode, open items are filed to the project repo.">
        <span>Backlog{name ? ` · ${name}` : ''}</span>
        <span className="ml-auto normal-case tracking-normal font-normal">{openCount} open</span>
      </div>
      {errorLine}
      {rows.length === 0 ? (
        <div className="px-3 py-3 text-xs text-gray-500">Nothing open. Asks and loose ends from this project collect here.</div>
      ) : rows.map((i) => (
        <div key={i.key} className="px-3 py-2 border-b border-gray-800/60 flex items-start gap-2 text-xs">
          <div className="min-w-0 flex-1">
            <div className={`break-words ${i.state === 'done' || i.state === 'dismissed' ? 'text-gray-500 line-through' : 'text-gray-200'}`}>{i.text}</div>
            <div className="mt-0.5 text-[10px] text-gray-500">
              {LABEL[i.state]}{i.handler ? ` · ${HANDLED[i.handler]}` : ''}
              {i.issueUrl?.startsWith('https://github.com/') && <> · <a href={i.issueUrl} target="_blank" rel="noreferrer" className="underline hover:text-gray-300">issue</a></>}
            </div>
          </div>
          {(i.state === 'open' || i.state === 'in_progress') && (
            <div className="flex shrink-0 gap-1">
              <button disabled={busy} onClick={() => move(i, 'done')} aria-label={`Mark done: ${i.text}`}
                className="px-1.5 py-0.5 rounded border border-gray-700 text-gray-300 hover:border-amber-500/40 disabled:opacity-40">Done</button>
              <button disabled={busy} onClick={() => move(i, 'dismissed')} aria-label={`Dismiss: ${i.text}`}
                className="px-1.5 py-0.5 rounded text-gray-500 hover:text-gray-300 disabled:opacity-40">Dismiss</button>
            </div>
          )}
        </div>
      ))}
      {(finished > 0 || live.length > SHOWN) && (
        <button onClick={() => setAll(!all)} className="w-full px-3 py-1.5 text-left text-[11px] text-gray-500 hover:text-gray-300">
          {all ? 'Show open only' : `Show all (${state.items.length})`}
        </button>
      )}
    </section>
  )
}
