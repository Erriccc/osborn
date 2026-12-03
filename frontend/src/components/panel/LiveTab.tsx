'use client'

// Live tab (#470 slice 1): files touched this turn by folder, the current one
// lit, and the agents that worked. Modelled on the Outputs tab's rows and tokens.
import { useMemo } from 'react'
import { usePanelData } from './PanelDataContext'
import { registerTab } from './registry'
import { sceneAt } from '@/lib/live-scene'

function LiveTab() {
  const { messages } = usePanelData()
  const scene = useMemo(() => sceneAt(messages), [messages])
  if (!scene.folders.length && !scene.agents.length) {
    return <div className="p-4 text-sm text-gray-500">Nothing in motion yet. Files Osborn touches this turn show up here.</div>
  }
  return (
    <div className="p-3 space-y-3 overflow-y-auto h-full text-sm">
      {scene.agents.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {scene.agents.map((a) => <span key={a} className="px-2 py-0.5 rounded-full bg-gray-800 text-gray-300 text-xs">{a}</span>)}
        </div>
      )}
      {scene.folders.map((f) => (
        <div key={f.dir}>
          <div className="text-xs text-gray-500 truncate" title={f.dir}>{f.dir}</div>
          <ul className="mt-1 space-y-0.5">
            {f.files.map((file) => (
              <li key={file.path} title={file.path}
                className={`px-2 py-1 rounded truncate ${file.current ? 'bg-blue-500/15 text-ink border-l-2 border-blue-400' : 'text-gray-400'}`}>
                {file.name}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

registerTab({ id: 'live', label: 'Live', component: LiveTab, order: 1 })
