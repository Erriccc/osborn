// "Waiting on you" detection (#710, #946), shared by the backlog ledger (scripts/issue-sweep.ts) and the live call's
// pause read-out (lib/work-queue.ts): one copy of what counts as an unanswered question for the owner. No imports.

/** Who the automation posts as: the repo's own token, or the loop's GitHub App (issue-agent.yml). */
export const APP_BOT = 'osborn-voice-native[bot]'
export const BOTS = ['github-actions[bot]', APP_BOT]
export const isBot = (login: unknown) => BOTS.includes(String(login))
export const QUESTION = 'Question for owner:'
export const FOUNDER_LABEL = 'needs:founder'

/** The live call's take/release comments (#993) start with this marker: automated, never the owner's answer to anything. */
export const LOCAL_MARKER = '<!-- osborn-local:'
export const isLocalMarker = (c: { body?: string } | null | undefined) => String(c?.body ?? '').trimStart().startsWith(LOCAL_MARKER)

/**
 * The newest take/release marker on an item, counted only from the owner or the loop's App: anyone can comment on a
 * public repo. True when it says "taken" and is under `maxAgeMs` old. `owner` is the repo slug's owner, so on an org-owned
 * repo no person matches and only the App's markers count: it fails safe (a marker is ignored, never wrongly honoured).
 */
export function takenByLiveCall(comments: CommentLike[], owner: string, nowMs: number, maxAgeMs = 6 * 3600_000): boolean {
  const last = newest(comments, (c) => (c.user?.login === owner || c.user?.login === APP_BOT) && isLocalMarker(c))
  return !!last && String(last.body).trimStart().startsWith(`${LOCAL_MARKER}taken`) && nowMs - Date.parse(last.updated_at ?? last.created_at) < maxAgeMs
}

/** A comment as the REST API shapes it: {user:{login}, body, created_at, updated_at?}. */
export interface CommentLike { user?: { login?: string }; body?: string; created_at: string; updated_at?: string }

/** The newest comment (by last edit, as `askedAt`: the agent edits its hand-off in place) that passes `pred`. */
export const newest = <T extends CommentLike>(cs: T[] = [], pred: (c: T) => boolean): T | undefined =>
  [...cs].filter(pred).sort((a, b) => Date.parse(a.updated_at ?? a.created_at) - Date.parse(b.updated_at ?? b.created_at)).pop()

/** When the agent's question comment was asked: its last edit. */
export const askedAt = (c: CommentLike) => Date.parse(c.updated_at ?? c.created_at)

/** #710's rule: the newest bot "Question for owner:" comment with no later owner comment, else null. */
export const openQuestion = <C extends CommentLike>(comments: C[], owner: string): C | null => {
  const cs = [...comments].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  // Only the agent's own questions: anyone can comment on a public repo.
  const qi = cs.map((c) => isBot(c.user?.login) && String(c.body ?? '').includes(QUESTION)).lastIndexOf(true)
  if (qi < 0) return null
  // The agent edits its progress comment to add the question, so time it from the edit.
  const asked = askedAt(cs[qi])
  return cs.slice(qi + 1).some((c) => c.user?.login === owner && !isLocalMarker(c) && Date.parse(c.created_at) >= asked) ? null : cs[qi]
}

/** A workflow stop notice (automatic continuing stopped, a CI fix that failed again): a status for the owner, not a question to decide. */
export const isNotice = (c: any) => isBot(c?.user?.login) && /<!-- agent-(?:continue|ci-retry):stop/.test(String(c?.body ?? ''))

/** Issue numbers named in the same blank-line block as a "(chosen)" option of a design doc: only that question is decided (the same rule as `decided` in agent/src/claim.ts). */
export const decidedByDocs = (docs: string[]): Set<number> => new Set(docs.flatMap((d) => d.split(/\n\s*\n/).filter((b) => /\(chosen\)/i.test(b)).flatMap((b) => [...b.matchAll(/(?<![\w/])#(\d+)\b/g)].map((m) => +m[1]))))

/**
 * #946: the question on `number` (asked at `q`) is answered elsewhere when a design doc chose, or the owner commented on
 * another item (not in `own`, the skipped numbers) after it was asked, saying answers/answered/decided/resolves near `#number`.
 */
export function answeredElsewhere(number: number, q: CommentLike, { comments, decided, own, owner }: { comments: Record<number, CommentLike[]>; decided: ReadonlySet<number>; own?: ReadonlySet<number>; owner: string }): boolean {
  if (isNotice(q)) return false
  if (decided.has(number)) return true
  const asked = askedAt(q)
  const names = new RegExp(`(?<!\\bnot\\s)(?<!n't\\s)\\b(?:answers?|answered|decided|resolves?)\\b[^\\n.;]*#${number}\\b`, 'i')
  return Object.entries(comments).some(([j, cs]) => +j !== number && !own?.has(+j) && cs.some((c) => c.user?.login === owner && !isLocalMarker(c) && Date.parse(c.created_at) >= asked && names.test(String(c.body ?? ''))))
}

/** The first line of a question comment, after "Question for owner:". */
export const questionLine = (q: CommentLike): string => String(q.body).split('\n').find((l) => l.includes(QUESTION))!.replace(/^.*?Question for owner:/, '').trim()
