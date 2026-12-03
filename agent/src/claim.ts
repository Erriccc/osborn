// The one claim-line parser (docs/issue-flow.md): the issue sweep and the feed both read it.
const CLAIM = /^claim:\s+(\S+)\s+(\S+)\s+(\S+?)[.,;]*[ \t]*$/m
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

/** First claim line of a text. `ms` is NaN when the expiry is not a full ISO time with Z or an offset. */
export function parseClaim(body: string) {
  const m = CLAIM.exec(body ?? '')
  if (!m) return null
  return { agent: m[1], session: m[2], expiry: m[3], ms: ISO.test(m[3]) ? Date.parse(m[3]) : NaN }
}
