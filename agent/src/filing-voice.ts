/**
 * filing-voice.ts — link a project to a repo and switch filing on or off by voice (#909).
 *
 * Pure: matching, the read-back and the confirmation step. index.ts applies a confirmed change with the same
 * `writeProjectMode` that Settings' "Confirm a repo" and the Privacy chip use, so there is one stored setting.
 * Only whole, short commands match; a change is never made before a spoken yes. It sits beside `sayFiling` (#685,
 * phone-voice-actions.ts), which answers the read-only question; this module owns the commands that change it.
 */
import { normalizeUtterance, CONFIRM_YES, CONFIRM_NO } from './phone-voice-actions.js'
import { isRepoSlug } from './config.js'
import type { LinkPending } from './project-link-flow.js'

export type FilingCommand =
  | { kind: 'link'; repo: string }
  | { kind: 'on' }
  | { kind: 'off' }

/** `server-link` / `server-create`: the project-to-repo link stored on the server (#653, project-link-flow.ts). */
export type FilingPending = { kind: 'link'; repo: string } | { kind: 'mode'; mode: 'public' | 'incognito' } | LinkPending

/** "erriccc slash osborn" / "erriccc/osborn" → owner/name; a repo name may carry dashes, dots and underscores spoken as words. */
export function spokenRepo(raw: string): string | null {
  const s = raw.toLowerCase().trim().replace(/[?!,]+$/, '').replace(/\.$/, '')
    .replace(/\s*\bslash\b\s*/g, '/').replace(/\s+(?:dash|hyphen)\s+/g, '-').replace(/\s+(?:dot|period)\s+/g, '.')
    .replace(/\s+underscore\s+/g, '_').replace(/\s*\/\s*/g, '/')
  return isRepoSlug(s) ? s : null
}

const LINK = /^(?:link|connect|attach|point) (?:this|the|my) (?:project|folder|repo|repository|workspace) (?:to|with|at) (?:the )?(?:github )?(?:repo |repository )?(.+)$/
const ON = /^(?:turn|switch) (?:issue |github )?filing on(?: for (?:this|the) project)?$|^(?:turn on|enable|start) (?:issue |github )?filing(?: for (?:this|the) project)?$/
const OFF = /^(?:turn|switch) (?:issue |github )?filing off(?: for (?:this|the) project)?$|^(?:turn off|disable|stop) (?:issue |github )?filing(?: for (?:this|the) project)?$/

/** The command in an utterance, or null (an ordinary turn). */
export function matchFilingCommand(text: string): FilingCommand | null {
  const s = normalizeUtterance(text)
  if (!s || s.split(' ').length > 14) return null
  // The repo is read from the raw words: normalizing drops "/", "-" and ".".
  const raw = String(text || '').replace(/[’']/g, '').replace(/\s+/g, ' ').trim().replace(/^(?:(?:ok|okay|hey|please|osborn)[ ,]+)+/i, '')
  const link = LINK.exec(raw.toLowerCase().replace(/[.!?]+$/, '').replace(/\s+please$/, ''))
  if (link) {
    const repo = spokenRepo(link[1])
    return repo ? { kind: 'link', repo } : null
  }
  if (ON.test(s)) return { kind: 'on' }
  if (OFF.test(s)) return { kind: 'off' }
  return null
}

/** Whether an utterance answers a pending change: true = yes, false = no, null = something else. */
export function filingAnswer(text: string): boolean | null {
  const s = normalizeUtterance(text)
  if (CONFIRM_YES.test(s)) return true
  if (CONFIRM_NO.test(s)) return false
  return null
}

/** What "on" lets through beyond issues (#689, #651): the same fact as the Privacy picker's hint (PrivacyPicker.tsx). */
export const PUBLIC_MODE_NOTE = `Public mode also lets my own pushes, pull requests and issues go through your approval mode.`

const projectName = (dir: string) => dir.split('/').filter(Boolean).pop() || dir

/**
 * What to say for a command: the read-back (with the change to apply on a yes), or a plain answer when nothing can
 * or needs to change. Turning filing on with no linked repo asks for one instead of failing.
 */
export function planFiling(cmd: FilingCommand, state: { on: boolean; repo?: string; via?: 'origin' | 'link' }, dir: string): { say: string; pending?: FilingPending } {
  const name = projectName(dir)
  if (cmd.kind === 'link') {
    // A folder with its own github.com origin is offered that origin to link (suggestedRepo), not another repo.
    if (state.via === 'origin' && state.repo) return { say: `The ${name} project has its own GitHub origin, ${state.repo}, so I offer to link that one, not another repo. Nothing changed.` }
    return { say: `Link the ${name} project to ${cmd.repo} and turn filing on? Follow-through items will be filed there as GitHub issues. ${PUBLIC_MODE_NOTE} Say yes to confirm.`, pending: { kind: 'link', repo: cmd.repo } }
  }
  if (cmd.kind === 'on') {
    if (state.on) return { say: `Filing is already on for the ${name} project${state.repo ? `, filing to ${state.repo}` : ', but it has no repo linked yet. Say "link this project to" and the owner, slash, name'}.` }
    if (!state.repo) return { say: `Which repo should the ${name} project file to? Say "link this project to" and then the owner, slash, name.` }
    return { say: `Turn filing on for the ${name} project, filing to ${state.repo}? ${PUBLIC_MODE_NOTE} Say yes to confirm.`, pending: { kind: 'mode', mode: 'public' } }
  }
  if (!state.on) return { say: `Filing is already off for the ${name} project. Nothing is filed on GitHub.` }
  return { say: `Switch the ${name} project to private, so nothing is filed on GitHub? Say yes to confirm.`, pending: { kind: 'mode', mode: 'incognito' } }
}

/** The line after a confirmed change was written (or failed). */
export function sayFilingChanged(p: { kind: 'link'; repo: string } | { kind: 'mode'; mode: 'public' | 'incognito' }, saved: boolean, repo?: string): string {
  if (!saved) return `I couldn't save that: the config file could not be written. Nothing changed.`
  if (p.kind === 'link') return `Done. This project is linked to ${p.repo} and filing is on.`
  return p.mode === 'public' ? `Filing is on${repo ? `, filing to ${repo}` : ''}.` : `Filing is off. This project is private; nothing is filed on GitHub.`
}

/** The once-only notice when items wait, no repo is linked on the server (the flush stops at `needs-link`) and no link can be offered. */
export function noRepoNotice(items: number): string {
  return `${items === 1 ? 'One follow-through item is' : `${items} follow-through items are`} not being filed because this project has no repo linked. Say "link this project to" and the owner, slash, name, or confirm a repo in Settings.`
}

/** The once-only notice when the server kept security-sounding items off GitHub (#653). */
export function heldNotice(items: number): string {
  return items === 1
    ? `One item looked security-related, so I kept it off GitHub. It stays in your local backlog.`
    : `${items} items looked security-related, so I kept them off GitHub. They stay in your local backlog.`
}
