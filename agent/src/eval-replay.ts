/**
 * eval-replay.ts: replay a prompt change against the frozen failure set (#846, part of #379).
 * Each case is one redacted turn that went wrong, with regex checks for the right and wrong answer. A responder
 * (a model call in the CLI, a stub in tests) answers each case under a prompt; `replay` scores before and after.
 */
export interface EvalCase {
  id: string
  /** Where the failure is documented (an issue number or a doc). */
  source: string
  /** What went wrong, one line. */
  failure: string
  /** The redacted user turn. */
  input: string
  /** Every pattern must match the reply. */
  mustMatch?: string[]
  /** No pattern may match the reply. */
  mustNotMatch?: string[]
}
export type Responder = (prompt: string, input: string) => Promise<string>
export interface CaseResult { id: string; before: boolean; after: boolean }

export function scoreCase(c: EvalCase, reply: string): boolean {
  const re = (p: string) => new RegExp(p, 'i')
  return (c.mustMatch ?? []).every(p => re(p).test(reply)) && !(c.mustNotMatch ?? []).some(p => re(p).test(reply))
}

export async function replay(cases: EvalCase[], before: string, after: string, respond: Responder): Promise<CaseResult[]> {
  const out: CaseResult[] = []
  for (const c of cases) out.push({ id: c.id, before: scoreCase(c, await respond(before, c.input)), after: scoreCase(c, await respond(after, c.input)) })
  return out
}

export function formatReplay(rs: CaseResult[]): string {
  const mark = (ok: boolean) => ok ? 'pass' : 'FAIL'
  const verdict = (r: CaseResult) => r.before === r.after ? (r.after ? 'same' : 'still failing') : r.after ? 'FIXED' : 'REGRESSED'
  const lines = rs.map(r => `${r.id.padEnd(28)} before ${mark(r.before)}  after ${mark(r.after)}  ${verdict(r)}`)
  const n = (f: (r: CaseResult) => boolean) => rs.filter(f).length
  lines.push('', `before ${n(r => r.before)}/${rs.length} pass, after ${n(r => r.after)}/${rs.length} pass, fixed ${n(r => !r.before && r.after)}, regressed ${n(r => r.before && !r.after)}`)
  return lines.join('\n')
}

/** Every pattern in the file must compile; a bad case fails the load, not the replay half way. */
export function validateCases(cs: unknown): EvalCase[] {
  if (!Array.isArray(cs)) throw new Error('eval set must be a JSON array')
  const ids = new Set<string>()
  for (const c of cs as EvalCase[]) {
    if (!c?.id || !c.input || !c.failure || !c.source) throw new Error(`eval case needs id, source, failure and input: ${JSON.stringify(c?.id)}`)
    if (ids.has(c.id)) throw new Error(`duplicate eval case id ${c.id}`)
    ids.add(c.id)
    if (!(c.mustMatch?.length || c.mustNotMatch?.length)) throw new Error(`eval case ${c.id} has no check`)
    for (const p of [...(c.mustMatch ?? []), ...(c.mustNotMatch ?? [])]) new RegExp(p, 'i')
  }
  return cs as EvalCase[]
}
