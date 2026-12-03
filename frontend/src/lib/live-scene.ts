// Live tab data (#470 slice 1): what the current turn is working on, from the
// tool rows already in the chat. Pure and free of React so a test can run it.
import type { ChatMessage } from '@/components/voice/shared'

export interface SceneFolder { dir: string; files: { path: string; name: string; current: boolean }[] }
export interface Scene { folders: SceneFolder[]; agents: string[]; current: string | null }

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'])

/** The scene for the turn after the last user message. The newest file tool row is "current". */
export function sceneAt(messages: readonly ChatMessage[]): Scene {
  let start = 0
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') { start = i + 1; break }
  const order: string[] = []
  const agents: string[] = []
  let current: string | null = null
  for (const m of messages.slice(start)) {
    const t = m.toolMeta
    if (!t) continue
    if (t.agentRole && !agents.includes(t.agentRole)) agents.push(t.agentRole)
    if (!FILE_TOOLS.has(t.tool) || !t.filePath) continue
    if (!order.includes(t.filePath)) order.push(t.filePath)
    current = t.filePath
  }
  const byDir = new Map<string, SceneFolder>()
  for (const p of order) {
    const i = p.lastIndexOf('/')
    const dir = i > 0 ? p.slice(0, i) : '.'
    const f = byDir.get(dir) || { dir, files: [] }
    f.files.push({ path: p, name: p.slice(i + 1), current: p === current })
    byDir.set(dir, f)
  }
  return { folders: Array.from(byDir.values()), agents, current }
}
