// Scorer for the context-based ask/agreement pass (#461, #851). Pure: no I/O.
// Case format and scrubbing rules: agent/tests/fixtures/intent-eval/README.md.

export type IntentKind = 'ask' | 'agreement' | 'idea' | 'none'

export interface IntentLabel {
  text: string
  kind: IntentKind
  /** For an agreement: the proposal text the short yes answers. */
  agreesWith?: string
}

export interface IntentCase {
  id: string
  turn: string
  prevAgentTurn: string
  ts: string
  source: 'mic' | 'typed'
  noisy: boolean
  labels: IntentLabel[]
}

/** One item the pass produced for a case. */
export interface IntentOutput {
  caseId: string
  text: string
  kind: IntentKind
  agreesWith?: string
  /** The pass filed it (queued it as a follow-through item). */
  filed: boolean
  /** The pass read it back to the user. */
  readBack: boolean
}

export interface IntentScore {
  /** Filed items that match an ask or agreement label / filed items; null with none filed. */
  filedPrecision: number | null
  /** Labelled asks read back / labelled asks; null with no labelled ask. */
  askReadBackRecall: number | null
  /** Labelled agreements whose output names the right proposal / labelled agreements; null with none. */
  shortYesAccuracy: number | null
  /** Filed items that are neither an ask nor an agreement: nobody said yes to them. */
  filedWithoutYes: number
}

const norm = (s: string | undefined): string =>
  (s ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()

const same = (a: { text: string; kind: IntentKind }, b: { text: string; kind: IntentKind }): boolean =>
  a.kind === b.kind && norm(a.text) === norm(b.text)

const ratio = (num: number, den: number): number | null => (den === 0 ? null : num / den)

export function scoreIntentPass(cases: IntentCase[], outputs: IntentOutput[]): IntentScore {
  const byCase = new Map<string, IntentOutput[]>()
  for (const o of outputs) byCase.set(o.caseId, [...(byCase.get(o.caseId) ?? []), o])
  const labelsOf = new Map(cases.map((c) => [c.id, c.labels]))

  let filed = 0
  let filedRight = 0
  let filedWithoutYes = 0
  for (const o of outputs) {
    if (!o.filed) continue
    filed++
    const hit = (labelsOf.get(o.caseId) ?? []).some((l) => (l.kind === 'ask' || l.kind === 'agreement') && same(l, o))
    if (hit) filedRight++
    if (o.kind !== 'ask' && o.kind !== 'agreement') filedWithoutYes++
  }

  let asks = 0
  let asksRead = 0
  let yes = 0
  let yesRight = 0
  for (const c of cases) {
    const outs = byCase.get(c.id) ?? []
    for (const l of c.labels) {
      if (l.kind === 'ask') {
        asks++
        if (outs.some((o) => o.readBack && same(l, o))) asksRead++
      } else if (l.kind === 'agreement') {
        yes++
        if (outs.some((o) => same(l, o) && norm(o.agreesWith) === norm(l.agreesWith))) yesRight++
      }
    }
  }

  return {
    filedPrecision: ratio(filedRight, filed),
    askReadBackRecall: ratio(asksRead, asks),
    shortYesAccuracy: ratio(yesRight, yes),
    filedWithoutYes,
  }
}

/** Parses a JSON-lines fixture; a blank line is skipped, a bad line throws with its number. */
export function parseIntentCases(jsonl: string): IntentCase[] {
  const kinds = new Set(['ask', 'agreement', 'idea', 'none'])
  const out: IntentCase[] = []
  jsonl.split('\n').forEach((line, i) => {
    if (!line.trim()) return
    let c: any
    try { c = JSON.parse(line) } catch { throw new Error(`line ${i + 1}: not JSON`) }
    const ok = c && typeof c.id === 'string' && typeof c.turn === 'string' && typeof c.prevAgentTurn === 'string' &&
      typeof c.ts === 'string' && (c.source === 'mic' || c.source === 'typed') && typeof c.noisy === 'boolean' &&
      Array.isArray(c.labels) && c.labels.every((l: any) => l && typeof l.text === 'string' && kinds.has(l.kind) &&
        (l.kind !== 'agreement' || typeof l.agreesWith === 'string'))
    if (!ok) throw new Error(`line ${i + 1}: not a valid case`)
    out.push(c)
  })
  return out
}
