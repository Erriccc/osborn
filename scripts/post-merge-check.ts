// Post-merge proof (docs/issue-flow.md "After merge"). Never labels or triggers, and closes an issue only on
// passing Live checks (--live). A check is judged by a model (PASS / FAIL / UNSURE, fail closed) when ANTHROPIC_API_KEY is
// set, else by the literal expected text.
//   --proof <pr>   merged agent PR (auto/* branch): one "Prove on live" checklist comment on the PR.
//   --live <sha>   after a website deploy of <sha>: run each merged PR's `Live check:` lines on the
//                  hosted browser engine and post the evidence on the PR and its issue. When every line
//                  passed, it closes each open issue the PR names as `Closes on proof: #N` (a judge model, when ANTHROPIC_API_KEY is set, only decides each line).
//   --serve <port> --driver <issue or PR>   loopback helper for an issue-agent run: the engine token and test account email on stdin,
//                  one route, POST /check {path, instruction, expected}, answered {kind, reason, evidence}.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { anthropicMessage } from '../agent/src/anthropic-message.js'
import { REPO } from '../frontend/src/lib/github-issue-mirror.js'
import { isBot, claimedItems, gh, ghOne, ghSend, quote, linkedIssue, stripComments, findLedger, bodySection } from './issue-sweep.js'

export const SITE = 'https://www.voice-native.com'
export const ENGINE = (process.env.OSBORN_ENGINE_URL || 'https://osborn-voice-e2e-k.fly.dev/control').replace(/\/+$/, '')
export const PROOF_MARKER = '<!-- post-merge-proof -->'
export const LIVE_MARKER = '<!-- live-check-result -->'
const DENY = ['/settings', '/admin', '/api', '/auth', '/dev', '/browser', '/test-skill']

const bare = (s: string) => s.trim().replace(/^`+|`+$/g, '').trim()

/** A line's optional bullet and checkbox prefix, shared with pr-signoff's `Live check:` / `Verify:` lines. */
export const LINE_PREFIX = '[ \\t]*(?:[-*][ \\t]+)?(?:\\[[ xX]\\][ \\t]+)?'
/** `Live check: <path> | <instruction> | <expected text>` lines (HTML comments ignored, so the template's example never counts). */
export function parseLiveChecks(body: string) {
  return [...stripComments(body).matchAll(new RegExp(`^${LINE_PREFIX}Live check:[ \\t]*([^|\\n]+)\\|([^|\\n]*)\\|([^\\n]+)$`, 'gim'))]
    .map((m) => ({ path: bare(m[1]), instruction: bare(m[2]), expected: bare(m[3]) }))
    .filter((c) => c.path && c.expected)
}

/** Why a path may not be driven on the live site, or null. Only www.voice-native.com; no pages that show keys. */
export function liveCheckRefusal(path: string): string | null {
  if (!/^\/[A-Za-z0-9\-._~/?=&%#]*$/.test(path) || path.includes('//') || path.includes('..')) return 'not a plain site path'
  let p: string
  try { p = decodeURIComponent(path).toLowerCase() } catch { return 'not a plain site path' }
  let u: URL
  try { u = new URL(p, SITE) } catch { return 'not a plain site path' }
  if (u.origin !== SITE) return 'not www.voice-native.com'
  if (DENY.some((d) => u.pathname === d || u.pathname.startsWith(`${d}/`))) return `refused page (${DENY.join(', ')})`
  if (/key|secret|token|credential|password/.test(p)) return 'refused: the page may show keys'
  return null
}

/** A merged PR whose Live check lines may run: from this repo (a fork author can still edit the body), merged since `since`. */
export const liveEligible = (p: any, since: number) =>
  !!p.merged_at && Date.parse(p.merged_at) > since && p.head?.repo?.full_name === REPO && parseLiveChecks(p.body).length > 0

/** Issues a PR body names as `Closes on proof: #N` (the hand-off's proof line; not a GitHub closing keyword). */
export const proofIssues = (body: string) => [...new Set([...stripComments(body).matchAll(/^[ \t]*Closes on proof:[ \t]*#(\d+)\b/gim)].map((m) => +m[1]))]

/** Our own marker comment: the bot's, since anyone can paste a marker into a comment. */
const hasMarker = (n: number, marker: string) =>
  gh(`repos/${REPO}/issues/${n}/comments?per_page=100`).some((c) => isBot(c.user?.login) && String(c.body ?? '').includes(marker))

export function proofComment(pr: { number: number; head?: { ref?: string }; body?: string }, files: string[]) {
  const issue = linkedIssue(pr)
  const claims = claimedItems(pr.body ?? '')
  const checks = parseLiveChecks(pr.body ?? '')
  const voice = files.some((f) => f.startsWith('agent/'))
  const rows = [
    ...claims.map((c) => `- [ ] ${quote(c, 500)}`),
    ...checks.map((c) => `- [ ] Live check \`${quote(c.path, 200)}\`: expects "${quote(c.expected, 200)}" (runs on the hosted browser after the website deploys)`),
    ...(voice ? ['- [ ] Agent and voice changes: prove from the voice session (agent deploys send no signal here)'] : []),
  ]
  if (!rows.length) rows.push('- [ ] No claimed items or repro in the PR body. Question for owner: what proves this on the live build?')
  return [
    PROOF_MARKER,
    `**Prove on live**${issue ? ` (#${issue})` : ''}: solved means the repro that failed before passes on the live build; no repro means a question for the owner. Tick each item once proven; nothing here closes the issue.`,
    ...rows,
  ].join('\n')
}

const comment = (n: number, body: string) => ghSend('POST', `repos/${REPO}/issues/${n}/comments`, { body })

function proof(n: number) {
  const pr = ghOne(`repos/${REPO}/pulls/${n}`)
  if (!pr.merged_at) return console.log(`PR #${n} is not merged; nothing to do.`)
  if (!/^auto\//.test(pr.head?.ref ?? '')) return console.log(`PR #${n} is not an agent PR; no proof checklist.`)
  if (hasMarker(n, PROOF_MARKER))
    return console.log(`PR #${n} already has its proof checklist.`)
  const files = gh(`repos/${REPO}/pulls/${n}/files?per_page=100`).map((f) => f.filename)
  comment(n, proofComment(pr, files))
  console.log(`Posted the proof checklist on #${n}.`)
}

/** What the judge is shown besides the page: the issue's Done when and the Backlog ledger lines naming it. */
type JudgeContext = { doneWhen: string; ledger: string }
type JudgeInput = JudgeContext & { instruction: string; expected: string; pageText: string }
const NO_CONTEXT: JudgeContext = { doneWhen: '', ledger: '' }
type Judgement = { verdict: 'PASS' | 'FAIL' | 'UNSURE'; reason: string; excerpt: string }
type Judge = (i: JudgeInput) => Promise<Judgement>

/** The ledger lines that name issue #n (at most 5). */
export const ledgerLines = (ledgerBody: string, n: number) =>
  stripComments(ledgerBody).split('\n').filter((l) => new RegExp(`#${n}\\b`).test(l)).slice(0, 5).map((l) => l.trim()).join('\n')

const squash = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/**
 * Fail closed: anything but a well-formed `VERDICT:` line is UNSURE, and a PASS counts only with an `EXCERPT:` that is
 * really on the page (the model's quote, checked against the text it was shown).
 */
export function parseJudgement(answer: string, pageText: string): Judgement {
  const field = (k: string) => new RegExp(`^[ \\t]*${k}:[ \\t]*(.*)$`, 'im').exec(answer)?.[1].trim() ?? ''
  const v = field('VERDICT').toUpperCase()
  const reason = field('REASON') || 'no reason given'
  const excerpt = field('EXCERPT').replace(/^["'`]+|["'`]+$/g, '')
  if (v === 'FAIL') return { verdict: 'FAIL', reason, excerpt: '' }
  if (v === 'PASS') {
    if (excerpt.length >= MIN_EXCERPT && squash(pageText.slice(0, JUDGE_PAGE_CHARS)).includes(squash(excerpt))) return { verdict: 'PASS', reason, excerpt }
    return { verdict: 'UNSURE', reason: 'the judge said PASS without quoting text that is on the page', excerpt: '' }
  }
  return { verdict: 'UNSURE', reason: v === 'UNSURE' ? reason : 'the judge gave no usable verdict', excerpt: '' }
}

const JUDGE_SYSTEM = readFileSync(fileURLToPath(new URL('./prompts/live-check-judge.md', import.meta.url)), 'utf-8').trim()

/** The judge sees this much of the page, and a PASS quote is checked against the same text. */
const JUDGE_PAGE_CHARS = 12_000
const MIN_EXCERPT = 15

export const judgePrompt = (i: JudgeInput) => [
  `<done_when>\n${i.doneWhen || '(none found)'}\n</done_when>`,
  `<ledger>\n${i.ledger || '(none)'}\n</ledger>`,
  `<action>${i.instruction || '(none)'}</action>`,
  `<expected_wording>${i.expected}</expected_wording>`,
  `<page_text>\n${i.pageText.slice(0, JUDGE_PAGE_CHARS)}\n</page_text>`,
].join('\n\n')

/** A judge that asks the Anthropic Messages API; throws on any HTTP or shape failure (runCheck then falls back to the literal expected text). */
export function anthropicJudge(apiKey: string, fetchFn: typeof fetch = fetch): Judge {
  return async (i) => {
    const r = await anthropicMessage({ apiKey, system: JUDGE_SYSTEM, user: judgePrompt(i), maxTokens: 300, timeoutMs: 60_000, fetchFn })
    if (r.status !== 200) throw new Error(`judge HTTP ${r.status}`)
    if (!r.text) throw new Error('judge answer had no text')
    return parseJudgement(r.text, i.pageText)
  }
}

type Check = { path: string; instruction: string; expected: string }
/** pass; mismatch: the site answered and the fix did not hold; infra: the engine failed, so nothing is known; refused: not run on purpose. */
type Kind = 'pass' | 'mismatch' | 'infra' | 'refused'
type Result = { kind: Kind; reason: string; evidence: string }

/** Only links the engine itself served (signed /media links). */
const engineLink = (u: unknown, base: string) => (typeof u === 'string' && u.startsWith(`${new URL(base).origin}/`) && !/\s|\)/.test(u) ? u : null)
const evidenceMd = (e: any, base: string, label: string, clip = true) => {
  const shot = engineLink(e?.screenshot, base), video = clip ? engineLink(e?.clip, base) : null
  return [shot ? `![${label} screenshot](${shot})` : null, video ? `[${label} video (mp4)](${video})` : null].filter(Boolean).join('\n')
}

/** A URL the tab may show in public evidence: on the site and not a refused page. */
export const allowedUrl = (u: unknown) => typeof u === 'string' && u.startsWith(`${SITE}/`) && !liveCheckRefusal(u.slice(SITE.length))

/**
 * Whether the /act video and screenshot may be posted: every URL the tab visited during the action is allowed.
 * `navigations` is null when the engine's navigation stream was not open for the whole action (path unknown).
 */
export function actEvidenceVerdict(navigations: string[] | null, effect: any): string | null {
  const unknown = 'video withheld, its path could not be verified'
  if (!navigations || typeof effect?.urlBefore !== 'string' || typeof effect?.urlAfter !== 'string') return unknown
  // The stream must account for a navigation the action reports.
  if (effect.urlBefore !== effect.urlAfter && !navigations.includes(effect.urlAfter)) return unknown
  const bad = [effect.urlBefore, ...navigations, effect.urlAfter].find((u) => !allowedUrl(u))
  return bad === undefined ? null : 'video withheld, the action passed through a refused page'
}

/** Every main-frame navigation the engine reports (all tabs) from `mark()` until `stop()`; null if the stream broke. */
async function watchNavigations(base: string, token: string, deadline: number, driver = 'post-merge-check') {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), Math.max(1_000, deadline - Date.now()))
  const seen: string[] = []
  let from = -1, broken = false, got = false, ready: () => void
  const isReady = new Promise<void>((r) => { ready = r })
  const r = await fetch(`${base}/events`, { headers: { 'x-engine-token': token, 'x-driver-id': driver }, signal: ac.signal })
  if (r.status !== 200 || !r.body || !String(r.headers.get('content-type')).includes('text/event-stream')) {
    clearTimeout(timer); ac.abort(); return null
  }
  const done = (async () => {
    const dec = new TextDecoder()
    let buf = ''
    for await (const chunk of r.body as any) {
      buf += dec.decode(chunk, { stream: true })
      got = true; ready()
      let i
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2)
        for (const l of block.split('\n')) {
          if (!l.startsWith('data: ')) continue
          try { const e = JSON.parse(l.slice(6)); if (e?.event === 'navigation') seen.push(String(e.url ?? '')) } catch { seen.push('') }
        }
      }
    }
    broken = true
  })().catch(() => { broken = true })
  return {
    /** Waits for the stream and the engine's replay of recent events, then starts counting. */
    mark: async () => { await Promise.race([isReady, new Promise((r) => setTimeout(r, 10_000))]); await new Promise((r) => setTimeout(r, 500)); from = seen.length; return got && !broken },
    stop: async () => {
      await new Promise((r) => setTimeout(r, 500))
      const out = broken || from < 0 ? null : seen.slice(from)
      clearTimeout(timer); ac.abort(); await done
      return out
    },
  }
}

const httpWhy = (r: { status: number; j: any }) => `HTTP ${r.status}${r.j?.code ? `, ${quote(r.j.code, 40)}` : ''}`

/** One engine call, its timeout cut to the run's deadline. */
async function engine(base: string, token: string, deadline: number, path: string, body?: object, ms = 180_000, driver = 'post-merge-check') {
  const r = await fetch(`${base}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-engine-token': token, 'x-driver-id': driver, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(Math.max(1_000, Math.min(ms, deadline - Date.now()))),
  })
  let j: any = null
  try { j = await r.json() } catch { /* not JSON: treated as a failure, never printed */ }
  return { status: r.status, j }
}

/** The signed-in email from the page's Supabase session (cookie, chunked or `base64-` encoded, else localStorage); '' when none or ambiguous. */
export const SIGNED_IN_EMAIL = `(() => {
  const found = new Set();
  const take = (raw) => { try {
    const s = raw.startsWith('base64-') ? atob(raw.slice(7).replace(/-/g, '+').replace(/_/g, '/')) : raw;
    const e = JSON.parse(s)?.user?.email; if (typeof e === 'string') found.add(e.toLowerCase());
  } catch {} };
  const jar = {};
  for (const p of document.cookie.split(/;\\s*/)) { const i = p.indexOf('='); if (i > 0) { try { jar[p.slice(0, i)] = decodeURIComponent(p.slice(i + 1)) } catch {} } }
  const bases = new Set(Object.keys(jar).filter((k) => /^sb-.+-auth-token(\\.\\d+)?$/.test(k)).map((k) => k.replace(/\\.\\d+$/, '')));
  for (const b of bases) {
    if (jar[b] !== undefined) { take(jar[b]); continue }
    let s = ''; for (let i = 0; jar[b + '.' + i] !== undefined; i++) s += jar[b + '.' + i];
    take(s);
  }
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^sb-.+-auth-token$/.test(k)) take(localStorage.getItem(k) || '') }
  return found.size === 1 ? [...found][0] : '';
})()`

async function runCheck(base: string, token: string, deadline: number, c: Check, driver = 'post-merge-check', account?: string, judge?: Judge, ctx: JudgeContext = NO_CONTEXT): Promise<Result> {
  const call = (path: string, body?: object, ms?: number) => engine(base, token, deadline, path, body, ms, driver)
  const infra = (reason: string): Result => ({ kind: 'infra', reason, evidence: '' })
  const open = await call('/tab', { op: 'open', url: `${SITE}${c.path}`, owner: driver })
  if (open.status !== 200 || open.j?.ok === false) return infra(`could not open the page (${httpWhy(open)})`)
  try {
    // Only the given account may be driven; an unreadable session counts as another account.
    if (account) {
      const who = await call('/eval', { expression: SIGNED_IN_EMAIL }, 30_000)
      const email = who.status === 200 && who.j?.ok === true && typeof who.j.value === 'string' ? who.j.value : ''
      if (email !== account) return { kind: 'refused', reason: 'not run: the browser is not signed in as the test account', evidence: '' }
    }
    // The tab must be on an allowed page of the site: before the action (a redirect) and after it.
    const away = async (): Promise<Result | null> => {
      const at = await call('/eval', { expression: 'location.href' }, 30_000)
      if (at.status !== 200 || at.j?.ok !== true) return infra(`could not read the page address (${httpWhy(at)})`)
      const href = typeof at.j.value === 'string' ? at.j.value : ''
      const why = href.startsWith(`${SITE}/`) ? liveCheckRefusal(href.slice(SITE.length)) : 'left www.voice-native.com'
      return why ? { kind: 'refused', reason: `evidence withheld, the page moved (${why})`, evidence: '' } : null
    }
    const before = await away()
    if (before) return before
    let actEvidence = ''
    if (c.instruction) {
      // Its video and screenshot are posted only when every page the tab visited during the action is allowed.
      const nav = await watchNavigations(base, token, deadline, driver).catch(() => null)
      const watching = nav ? await nav.mark() : false
      let navigations: string[] | null = null
      // Stopped even when /act throws, so the stream never outlives the check.
      const act = await call('/act', { instruction: c.instruction }).finally(async () => { navigations = nav ? await nav.stop() : null })
      if (act.status !== 200 || !act.j) return infra(`the action did not run (${httpWhy(act)})`)
      const withheld = actEvidenceVerdict(watching ? navigations : null, act.j.effect)
      actEvidence = withheld ? withheld : evidenceMd(act.j.evidence, base, 'action')
      if (act.j.ok !== true) {
        const moved = await away()
        if (moved) return { ...moved, evidence: withheld ? withheld : '' }
        return { kind: 'mismatch', reason: `the action ran but changed nothing (${act.j.code ? quote(act.j.code, 40) : 'not ok'})`, evidence: actEvidence }
      }
    }
    const after = await away()
    if (after) return { ...after, evidence: actEvidence.startsWith('video withheld') ? actEvidence : '' }
    // The literal check runs on the whole page; the judge is shown only the first JUDGE_PAGE_CHARS of it.
    const ev = await call('/eval', { expression: `JSON.stringify({hit: document.body.innerText.includes(${JSON.stringify(c.expected)}), text: document.body.innerText.slice(0, ${judge ? JUDGE_PAGE_CHARS : 0})})` }, 30_000)
    let read: { hit: boolean; text: string } | null = null
    try { read = ev.status === 200 && ev.j?.ok === true ? JSON.parse(String(ev.j.value)) : null } catch { /* reported below */ }
    if (!read) return infra(`could not read the page text (${httpWhy(ev)})`)
    const shot = await call('/shot', {}, 60_000).catch(() => null)
    const evidence = [actEvidence, shot?.status === 200 ? evidenceMd(shot.j?.evidence, base, 'page', false) : ''].filter(Boolean).join('\n')
    if (!judge) return read.hit ? { kind: 'pass', reason: 'expected text found', evidence } : { kind: 'mismatch', reason: 'expected text not found', evidence }
    const pageText = read.text
    let j: Judgement
    try { j = await judge({ ...ctx, instruction: c.instruction, expected: c.expected, pageText }) } catch (e) {
      // A judge that cannot answer (a revoked key, an outage) falls back to the literal expected text, as with no key.
      const found = read.hit
      return { kind: found ? 'pass' : 'mismatch', reason: `${found ? 'expected text found' : 'expected text not found'} (the judge failed: ${quote((e as Error).message, 80)})`, evidence }
    }
    const literal = read.hit ? 'expected wording present' : 'expected wording differs'
    const note = `${quote(j.reason, 300)} (${literal})${j.excerpt ? `; page says: "${quote(j.excerpt, 200)}"` : ''}`
    if (j.verdict === 'PASS') return { kind: 'pass', reason: `judge PASS: ${note}`, evidence }
    return { kind: 'mismatch', reason: `judge ${j.verdict}${j.verdict === 'UNSURE' ? ' (counts as FAIL)' : ''}: ${note}`, evidence }
  } finally {
    await call('/tab', { op: 'close' }, 30_000).catch(() => {})
  }
}

/** Stops starting new checks when less than this is left; a check's calls are cut to the deadline anyway. */
const CHECK_RESERVE_MS = 120_000

/** Why a Live check may not run at all (its page, or an instruction naming keys or a refused page), or null. */
export const checkRefusal = (c: Check) =>
  liveCheckRefusal(c.path) ?? (/key|secret|token|credential|password|settings|admin/i.test(c.instruction) ? 'refused: the instruction names keys or a refused page' : null)

/** A stopped engine boots on the first request (about 2 minutes). */
async function waitHealthy(base: string, until: number, sleep: (ms: number) => Promise<unknown>) {
  let healthy = false
  while (!healthy) {
    healthy = await fetch(`${base}/health`, { signal: AbortSignal.timeout(30_000) }).then((r) => r.ok).catch(() => false)
    if (healthy || Date.now() >= until) break
    await sleep(10_000)
  }
  return healthy
}

/** A failed context read (a deleted issue, no network) only costs the judge its extra context. */
const safeContext = (f: (p: any) => JudgeContext, p: any): JudgeContext => { try { return f(p) } catch { return NO_CONTEXT } }

/**
 * Runs the due PRs' Live check lines and posts the results. No marker, and no comment at all, when the engine
 * never came up or every check failed on the engine, so the next deploy retries. The issue hears "did not match"
 * only for real mismatches.
 */
export async function runLive({ due, sha, token, post, issueClosed, close = () => {}, judge, contextFor = () => NO_CONTEXT, base = ENGINE, deadline, healthUntil, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)) }: {
  due: any[]; sha: string; token: string; post: (n: number, body: string) => unknown; issueClosed: (n: number) => boolean
  close?: (n: number, body: string) => void
  judge?: Judge; contextFor?: (p: any) => JudgeContext
  base?: string; deadline: number; healthUntil: number; sleep?: (ms: number) => Promise<unknown>
}) {
  if (!await waitHealthy(base, healthUntil, sleep)) return console.log(`The engine did not come up; nothing posted, ${due.length} PR(s) retry on the next deploy.`)
  for (const p of due) {
    if (deadline - Date.now() < CHECK_RESERVE_MS) { console.log(`Time budget spent; PR #${p.number} and later retry on the next deploy.`); break }
    const issue = linkedIssue(p)
    const results: { c: Check; r: Result }[] = []
    const context = safeContext(contextFor, p)
    for (const [i, c] of parseLiveChecks(p.body).entries()) {
      const refused = checkRefusal(c)
      const r: Result = refused ? { kind: 'refused', reason: `not run: ${refused}`, evidence: '' }
        : deadline - Date.now() < CHECK_RESERVE_MS ? { kind: 'infra', reason: 'not run: the time budget ran out', evidence: '' }
        : await runCheck(base, token, deadline, c, 'post-merge-check', undefined, judge, context).catch((e) => ({ kind: 'infra' as const, reason: `engine call failed (${(e as Error).name})`, evidence: '' }))
      console.log(`PR #${p.number} check ${i + 1}: ${r.kind}`)
      results.push({ c, r })
    }
    const count = (k: Kind) => results.filter((x) => x.r.kind === k).length
    const [passed, mismatched, infra] = [count('pass'), count('mismatch'), count('infra')]
    if (!results.length || infra === results.length) { console.log(`PR #${p.number}: every check failed on the engine; nothing posted, it retries on the next deploy.`); continue }
    const label: Record<Kind, string> = { pass: 'pass', mismatch: 'FAIL', infra: 'could not run (engine)', refused: 'not run' }
    const rows = results.map(({ c, r }) => `- [${r.kind === 'pass' ? 'x' : ' '}] \`${quote(c.path, 200)}\` expects "${quote(c.expected, 200)}": ${label[r.kind]}, ${r.reason}${r.evidence ? `\n\n${r.evidence.split('\n').map((l) => `  ${l}`).join('\n')}\n` : ''}`)
    const tally = [`${passed} passed`, mismatched ? `${mismatched} did not match` : '', results.length - passed - mismatched ? `${results.length - passed - mismatched} could not run` : ''].filter(Boolean).join(', ')
    const head = `**Live check after deploy** of ${sha.slice(0, 7)} for #${p.number}: ${passed === results.length ? `all ${passed} passed` : `${tally} of ${results.length}`} on ${SITE}.`
    const posted: any = post(p.number, [LIVE_MARKER, head, ...rows].join('\n'))
    // Closes on proof: every Live check passed, so each open issue the PR named on that line closes with the evidence;
    // any other result is a note on it (and on the linked issue), which stays open.
    const proof = proofIssues(p.body)
    const evidence = typeof posted?.html_url === 'string' ? posted.html_url : `https://github.com/${REPO}/pull/${p.number}`
    for (const n of new Set([issue, ...proof])) {
      if (!n || n === p.number) continue
      if (passed === results.length && proof.includes(n) && !issueClosed(n)) {
        close(n, [head, `Every Live check passed and #${p.number} says "Closes on proof", so this issue closes on that evidence (${evidence}). Reopen it if the live build still fails.`, ...rows].join('\n'))
        continue
      }
      const note = mismatched
        ? (issueClosed(n) ? 'The fix did not match on the live build. This issue was closed by the merge; nothing here reopens it, the owner decides.'
          : 'The fix did not match on the live build; this issue stays open until it does.')
        : passed === results.length ? 'Evidence from the live build; the owner decides whether to close.'
        : 'Some checks could not run on the live build; nothing here is a verdict on the fix, the owner decides.'
      post(n, [head, note, ...rows].join('\n'))
    }
  }
}

/** Per-run budget, under the live-check job's timeout-minutes (30) less setup. */
const RUN_BUDGET_MS = 22 * 60_000

async function live(sha: string) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('--live needs the deployed commit sha')
  const start = Date.now()
  const since = start - 7 * 864e5
  const merged = ghOne(`repos/${REPO}/pulls?state=closed&sort=updated&direction=desc&per_page=100`)
    .filter((p) => liveEligible(p, since))
  const due = []
  for (const p of merged) {
    // In this deploy: its merge commit is the deployed sha or behind it.
    const cmp = ghOne(`repos/${REPO}/compare/${p.merge_commit_sha}...${sha}?per_page=1`)
    if (!['ahead', 'identical'].includes(cmp.status)) continue
    if (hasMarker(p.number, LIVE_MARKER)) continue
    due.push(p)
  }
  if (!due.length) return console.log('No merged PR in this deploy has an unrun Live check line.')
  const token = process.env.OSBORN_ENGINE_TOKEN ?? ''
  if (!token) return console.log(`Skipped: OSBORN_ENGINE_TOKEN is not set, so ${due.length} PR(s) with Live check lines were not run.`)
  const key = process.env.ANTHROPIC_API_KEY ?? ''
  let ledgerBody = ''
  if (key) try { ledgerBody = String(findLedger(gh(`repos/${REPO}/issues?state=open&per_page=100`).filter((i) => !i.pull_request))?.body ?? '') } catch { /* the judge then runs without ledger lines */ }
  const doneWhenOf = (body: string) => bodySection(body, 'Done when') || bodySection(body, 'Done when', '###') || bodySection(body, 'Expected vs actual', '###') 
  const contextFor = (p: any): JudgeContext => {
    const ns = [...new Set([linkedIssue(p), ...proofIssues(p.body)].filter((n): n is number => !!n && n !== p.number))]
    return {
      doneWhen: ns.map((n) => doneWhenOf(String(ghOne(`repos/${REPO}/issues/${n}`).body ?? ''))).filter(Boolean).join('\n\n').slice(0, 3000),
      ledger: ns.map((n) => ledgerLines(ledgerBody, n)).filter(Boolean).join('\n').slice(0, 1500),
    }
  }
  console.log(key ? 'Judging each check with a model.' : 'No ANTHROPIC_API_KEY: checks fall back to the literal expected text.')
  await runLive({
    due, sha, token, post: comment, contextFor: key ? contextFor : undefined, judge: key ? anthropicJudge(key) : undefined, deadline: start + RUN_BUDGET_MS, healthUntil: Date.now() + 300_000,
    close: (n, body) => { comment(n, body); ghSend('PATCH', `repos/${REPO}/issues/${n}`, { state: 'closed', state_reason: 'completed' }) },
    issueClosed: (n) => ghOne(`repos/${REPO}/issues/${n}`).state === 'closed',
  })
}

/** Instructions an issue-agent check refuses: the tester may do anything on allowed pages except destroy. */
export const DESTRUCTIVE = ['delete', 'remove', 'erase', 'cancel subscription', 'close account', 'revoke']
// Each word with any ending ("deleting", "removed"); a phrase's words up to two words apart ("close my account").
const destructiveRe = new RegExp(`\\b(?:${DESTRUCTIVE.map((p) => p.split(' ').map((w) => `${w.replace(/e$/, '')}\\w*`).join('(?:\\s+\\S+){0,2}?\\s+')).join('|')})\\b`, 'i')
export const destructiveRefusal = (instruction: string) =>
  destructiveRe.test(instruction) ? 'refused: the instruction asks to delete, remove, cancel or revoke something' : null

const SERVE_MAX_CHECKS = 15
const SERVE_BUDGET_MS = 50 * 60_000
const SERVE_MAX_BODY = 4096

/**
 * Why the helper must not start: the token and the only account it may drive (the OSBORN_TEST_ACCOUNT_EMAIL secret)
 * come on stdin, one per line, never from its environment; a numeric issue or PR.
 */
export function serveRefusal(env: Record<string, string | undefined>, driver: string | undefined, token: string, account: string) {
  for (const k of ['OSBORN_ENGINE_TOKEN', 'OSBORN_TEST_ACCOUNT_EMAIL']) if (env[k]) return `${k} is in the environment; pipe it on stdin instead`
  if (!/^[0-9]+$/.test(driver ?? '')) return '--driver needs the issue or PR number'
  if (!token) return 'no engine token on stdin'
  if (!/^[^@\s]+@[^@\s]+$/.test(account)) return 'no test account email on the second stdin line'
  return null
}

/**
 * The issue agent's loopback route to the engine. Only POST /check {path, instruction, expected}; the driver id is
 * `issue-agent-<n>`, never from the request; only the test account is driven; at most 15 checks, one at a time.
 * Answers {kind, reason, evidence} with the token scrubbed; logs only each check's kind.
 */
export function serve({ port, driver, token, account, base = ENGINE, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)) }: {
  port: number; driver: string; token: string; account: string; base?: string; sleep?: (ms: number) => Promise<unknown>
}) {
  const id = `issue-agent-${driver}`
  const deadline = Date.now() + SERVE_BUDGET_MS
  const scrub = (s: string) => s.split(token).join('[redacted]')
  let count = 0, busy = false, healthy = false
  const srv = createServer((req, res) => {
    const send = (status: number, r: Result) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ kind: r.kind, reason: scrub(r.reason), evidence: scrub(r.evidence) }))
    }
    const refuse = (status: number, reason: string) => send(status, { kind: 'refused', reason, evidence: '' })
    if (req.method !== 'POST' || req.url !== '/check') { res.writeHead(404).end(); req.resume(); return }
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) { req.resume(); return refuse(415, 'send Content-Type: application/json') }
    let raw = '', over = false
    req.setEncoding('utf8')
    req.on('data', (d: string) => { if (over) return; raw += d; if (raw.length > SERVE_MAX_BODY) { over = true; raw = '' } })
    req.on('end', async () => {
      if (over) return refuse(413, `body over ${SERVE_MAX_BODY} bytes`)
      let b: any
      try { b = JSON.parse(raw) } catch { return refuse(400, 'body is not JSON') }
      const str = (v: unknown, max: number, empty = false) => (typeof v === 'string' && v.length <= max && (empty || v.trim()) ? v.trim() : null)
      const path = str(b?.path, 200), expected = str(b?.expected, 200), instruction = b?.instruction == null ? '' : str(b.instruction, 500, true)
      if (path === null || expected === null || instruction === null) return refuse(400, 'needs {"path","instruction","expected"} strings (path and expected up to 200 characters, instruction up to 500)')
      if (busy) return refuse(409, 'another check is running; send one at a time')
      if (count >= SERVE_MAX_CHECKS) return refuse(429, `not run: budget of ${SERVE_MAX_CHECKS} checks per run spent`)
      const n = ++count
      const c: Check = { path, instruction, expected }
      const why = checkRefusal(c) ?? destructiveRefusal(instruction)
      busy = true
      try {
        const r: Result = why ? { kind: 'refused', reason: `not run: ${why}`, evidence: '' }
          : deadline - Date.now() < CHECK_RESERVE_MS ? { kind: 'refused', reason: 'not run: the time budget ran out', evidence: '' }
          : !(healthy ||= await waitHealthy(base, Date.now() + 300_000, sleep)) ? { kind: 'infra', reason: 'the engine did not come up', evidence: '' }
          : await runCheck(base, token, deadline, c, id, account.toLowerCase()).catch((e) => ({ kind: 'infra' as const, reason: `engine call failed (${(e as Error).name})`, evidence: '' }))
        console.log(`check ${n}: ${r.kind}`)
        send(200, r)
      } finally { busy = false }
    })
  })
  return new Promise<typeof srv>((resolve, reject) => { srv.once('error', reject); srv.listen(port, '127.0.0.1', () => resolve(srv)) })
}

async function serveCli(portArg: string | undefined, driver: string | undefined) {
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  const [token = '', account = ''] = raw.split('\n').map((l) => l.trim())
  const why = !/^[0-9]+$/.test(portArg ?? '') ? '--serve needs a port' : serveRefusal(process.env, driver, token, account)
  if (why) { console.error(`live-check helper not started: ${why}`); process.exitCode = 1; return }
  await serve({ port: +portArg!, driver: driver!, token, account })
  console.log(`live-check helper listening on 127.0.0.1:${portArg} as issue-agent-${driver}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (f: string) => { const i = process.argv.indexOf(f); return i > 0 ? process.argv[i + 1] : undefined }
  if (arg('--proof')) proof(+arg('--proof')!)
  else if (arg('--live')) live(arg('--live')!).catch((e) => { console.error(`live check failed: ${(e as Error).message}`); process.exitCode = 1 })
  else if (process.argv.includes('--serve')) serveCli(arg('--serve'), arg('--driver')).catch((e) => { console.error(`live-check helper failed: ${(e as Error).name}`); process.exitCode = 1 })
  else console.log('usage: post-merge-check.ts --proof <pr> | --live <deployed sha> | --serve <port> --driver <issue or PR> (token, then test account email, on stdin)')
}
