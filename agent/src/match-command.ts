// The comment command behind /match and /reach (#624): which command a comment holds, who may call it,
// and the marker that lets a re-run edit its one reply in place.
export type MatchCommand = 'match' | 'reach'
export const MARKER = '<!-- agent-match -->'
export const withMarker = (md: string): string => `${MARKER}\n${md}`

/** The first /match or /reach that starts a line outside quotes and code fences; `/matches` is not a command. */
export function parseCommand(body: string): MatchCommand | null {
  let fence = false
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue }
    if (fence) continue
    const m = /^\s*\/(match|reach)(?![\w-])/i.exec(line)
    if (m) return m[1].toLowerCase() as MatchCommand
  }
  return null
}

/** Only people with write-level standing in the repo may call an agent. */
export const isCollaborator = (assoc: string): boolean => ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(assoc)
