/**
 * loops-offer.ts — follow-through (#378) slice 2: when a background slot frees, offer the hub ONE item this
 * process itself refused at the cap (never one read from a ledger file, which any agent can write). It never
 * starts one: the hub asks the user and calls mcp__dispatch__send only on a yes (approval mode applies).
 * The one exception is the opt-in backlog loop (#462, OSBORN_BACKLOG_LOOP, allow-all only; `takeForLoop`): it draws
 * from the same in-memory items, never a ledger's.
 */
import { dispatchFieldsOk } from './dispatch.js'
import { queuedLoopRecord } from './loops-ledger.js'
import { isQueuedOpen, orderForDispatch } from './project-backlog.js'

const OFFER_REPEAT_MS = 60 * 60 * 1000
const MAX_OFFERS = 2
const MAX_LOOP_TRIES = 2

type Held = { k: string; cwd: string; project: string; instruction: string; offers: number; last: number; source: 'explicit' | 'inferred'; at: string; tries: number; lastBefore: number }

export function makeOfferer(deps: { hubIdle: () => boolean; now?: () => number }) {
  const items = new Map<string, Held>()
  /** False once the user dismissed, closed or filed the item in the backlog: it is then neither offered nor sent. */
  const open = (i: Held) => isQueuedOpen(i.cwd, i.project, i.instruction)
  const now = deps.now ?? Date.now
  const key = (project: string, instruction: string) => queuedLoopRecord(instruction, project).id!
  return {
    /** Remember an item this process queued in the project folder `cwd`, with its full (already validated) instruction. `typed`: the user's own words. */
    add(project: string, instruction: string, typed: boolean, cwd: string): void {
      const k = key(project, instruction)
      if (dispatchFieldsOk(project, instruction) && !items.has(k)) items.set(k, { k, cwd, project, instruction: instruction.trim(), offers: 0, last: -Infinity, source: typed ? 'explicit' : 'inferred', at: new Date(now()).toISOString(), tries: 0, lastBefore: -Infinity })
    },
    /** A loop send did not happen (no free seat): give the try back and let the hub offer it again. */
    refundLoopTry(project: string, instruction: string): void {
      const i = items.get(key(project, instruction))
      if (i) { i.tries = Math.max(0, i.tries - 1); i.last = i.lastBefore }
    },
    /** The hub sent it: stop offering. */
    started(project: string, instruction: string): void { items.delete(key(project, instruction)) },
    /** The item due an offer first (the user's own, then the oldest), or null. At most 2 offers per item, an hour apart, never during a live turn. */
    onSlotFree(): { project: string; instruction: string } | null {
      if (!deps.hubIdle()) return null
      const t = now()
      for (const i of orderForDispatch([...items.values()])) {
        if (t - i.last < OFFER_REPEAT_MS) continue
        if (!open(i)) { items.delete(i.k); continue }
        i.last = t
        if (++i.offers >= MAX_OFFERS) items.delete(i.k)
        return { project: i.project, instruction: i.instruction }
      }
      return null
    },
    /**
     * The opt-in backlog loop's next item (same order), at most 2 tries each; it leaves the list only when `started` is
     * called. An item no longer open (see `isQueuedOpen`) is dropped, not sent.
     */
    takeForLoop(): { project: string; instruction: string } | null {
      if (!deps.hubIdle()) return null
      for (const i of orderForDispatch([...items.values()])) {
        if (i.tries >= MAX_LOOP_TRIES) continue
        if (!open(i)) { items.delete(i.k); continue }
        i.tries++
        i.lastBefore = i.last
        i.last = now()  // in flight: not offered to the hub for an hour meanwhile (a "yes" there would send it twice)
        return { project: i.project, instruction: i.instruction }
      }
      return null
    },
  }
}
