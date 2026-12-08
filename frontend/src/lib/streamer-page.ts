// Streamer project page (#563): the pure rules. The page stores only an order
// and a note per GitHub issue or PR; status comes from GitHub at read time.
// No credit amounts anywhere (slice 3).

export interface PageItem {
  repo: string // owner/name
  number: number
  note: string
}

export type ItemStatus = 'open' | 'claimed' | 'in review' | 'merged' | 'closed'

export const MAX_ITEMS = 50
export const MAX_NOTE = 200
const REPO = /^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/
const SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/

export const isSlug = (s: unknown): s is string => typeof s === 'string' && SLUG.test(s)

/** "owner/name#12", or a github.com issue/pull URL, to an item with no note. */
export function parseItemRef(ref: string): Omit<PageItem, 'note'> | null {
  const t = ref.trim()
  const m = /^([^\s#]+)#(\d{1,9})$/.exec(t) ?? /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/(?:issues|pull)\/(\d{1,9})(?:[/?#].*)?$/.exec(t)
  if (!m || !REPO.test(m[1])) return null
  const number = Number(m[2])
  return number > 0 ? { repo: m[1], number } : null
}

const keyOf = (i: { repo: string; number: number }) => `${i.repo.toLowerCase()}#${i.number}`

/** Cleans a stored or submitted list: bad rows and repeats are dropped, order kept. */
export function cleanItems(raw: unknown): PageItem[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: PageItem[] = []
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const { repo, number, note } = r as Record<string, unknown>
    if (typeof repo !== 'string' || !REPO.test(repo) || !Number.isInteger(number) || (number as number) < 1) continue
    const item = { repo, number: number as number, note: typeof note === 'string' ? note.trim().slice(0, MAX_NOTE) : '' }
    if (seen.has(keyOf(item))) continue
    seen.add(keyOf(item))
    out.push(item)
    if (out.length >= MAX_ITEMS) break
  }
  return out
}

export type Edit =
  | { op: 'add'; ref: string; note?: string; position?: number }
  | { op: 'remove'; ref: string }
  | { op: 'move'; ref: string; position: number } // 0 is first
  | { op: 'note'; ref: string; note: string }

/** Applies one edit ("put #12 first" is move to 0). Null when it does not apply. */
export function applyEdit(items: PageItem[], e: Edit): PageItem[] | null {
  const ref = parseItemRef(e.ref)
  if (!ref) return null
  const at = items.findIndex((i) => keyOf(i) === keyOf(ref))
  const list = items.slice()
  if (e.op === 'add') {
    if (at >= 0 || list.length >= MAX_ITEMS) return null
    const pos = Math.min(Math.max(Math.trunc(e.position ?? list.length), 0), list.length)
    list.splice(pos, 0, { ...ref, note: (e.note ?? '').trim().slice(0, MAX_NOTE) })
    return list
  }
  if (at < 0) return null
  if (e.op === 'remove') {
    list.splice(at, 1)
    return list
  }
  if (e.op === 'move') {
    const [it] = list.splice(at, 1)
    list.splice(Math.min(Math.max(Math.trunc(e.position), 0), list.length), 0, it)
    return list
  }
  list[at] = { ...list[at], note: e.note.trim().slice(0, MAX_NOTE) }
  return list
}

/** What the GitHub reader hands over for one item. */
export interface GhFacts {
  isPr: boolean
  state: 'open' | 'closed'
  merged: boolean
  claimed: boolean // `isClaimed` of the item's labels
  claimer?: string
  openPr?: { number: number; author?: string } // an open PR that names this issue
}

/** The claim rule of `claimState` in agent/src/claim.ts (the frontend cannot import the agent package; agent/tests/claim-parity.test.ts keeps them equal): the `q:claimed` label holds an issue; an assignee does not, a claim comment only on a labelled issue. An open PR is `openPr`, handled by `statusOf`. */
export const isClaimed = (labels: string[]): boolean => labels.includes('q:claimed')

export function statusOf(f: GhFacts): ItemStatus {
  if (f.isPr) return f.merged ? 'merged' : f.state === 'closed' ? 'closed' : 'in review'
  if (f.state === 'closed') return 'closed'
  if (f.openPr) return 'in review'
  return f.claimed ? 'claimed' : 'open'
}

/** An open PR names issue n by an `auto/<n>-*` branch or a Fixes/Closes/Resolves/Refs line. */
export function prNamesIssue(pr: { head: string; body: string | null }, n: number): boolean {
  if (new RegExp(`^auto/${n}-`).test(pr.head)) return true
  return new RegExp(`\\b(?:fixes|closes|resolves|refs)\\s+#${n}\\b`, 'i').test(pr.body ?? '')
}
