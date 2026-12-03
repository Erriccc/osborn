// Post-merge proof (docs/issue-flow.md "After merge"). No model call; never labels or triggers, and closes an issue only on
// passing Live checks (--live).
//   --proof <pr>   merged agent PR (auto/* branch): one "Prove on live" checklist comment on the PR.
//   --live <sha>   after a website deploy of <sha>: run each merged PR's `Live check:` lines on the
//                  hosted browser engine and post the evidence on the PR and its issue. When every line
//                  passed, it closes each open issue the PR names as `Closes on proof: #N` (proof, not a model).
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { REPO } from '../frontend/src/lib/github-issue-mirror.js'
import { isBot, gh, ghSend, quote } from './issue-sweep.js'

export const SITE = 'https://www.voice-native.com'
export const ENGINE = (process.env.OSBORN_ENGINE_URL || 'https://osborn-voice-e2e-k.fly.dev/control').replace(/\/+$/, '')
export const PROOF_MARKER = '<!-- post-merge-proof -->'
export const LIVE_MARKER = '<!-- live-check-result -->'
const DENY = ['/settings', '/admin', '/api', '/auth', '/dev', '/browser', '/test-skill']

const noComments = (s: string) => String(s ?? '').replace(/<!--[\s\S]*?-->/g, '')
const bare = (s: string) => s.trim().replace(/^`+|`+$/g, '').trim()

/** `Live check: <path> | <instruction> | <expected text>` lines (HTML comments ignored, so the template's example never counts). */
export function parseLiveChecks(body: string) {
  return [...noComments(body).matchAll(/^[ \t]*(?:[-*][ \t]+)?(?:\[[ xX]\][ \t]+)?Live check:[ \t]*([^|\n]+)\|([^|\n]*)\|([^\n]+)$/gim)]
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
export const proofIssues = (body: string) => [...new Set([...noComments(body).matchAll(/^[ \t]*Closes on proof:[ \t]*#(\d+)\b/gim)].map((m) => +m[1]))]

/** Our own marker comment: the bot's, since anyone can paste a marker into a comment. */
const hasMarker = (n: number, marker: string) =>
  gh(`repos/${REPO}/issues/${n}/comments?per_page=100`).some((c) => isBot(c.user?.login) && String(c.body ?? '').includes(marker))

/** The issue a PR works on: its auto/<n>-* branch, else the first Fixes|Closes|Resolves|Refs|Closes on proof: #n (as issue-agent.yml's target job). */
export function linkedIssue(pr: { head?: { ref?: string }; body?: string }): number | null {
  const b = /^auto\/(\d+)-/.exec(pr.head?.ref ?? '')
  if (b) return +b[1]
  const m = /\b(?:Fixes|Closes(?: on proof)?|Resolves|Refs):?\s+#(\d+)\b/i.exec(pr.body ?? '')
  return m ? +m[1] : null
}

/** What the PR says it did: the bullets (else the lines) of its "## What changed" section. */
export function claimedItems(body: string): string[] {
  const s = noComments(body)
  const m = /^##[ \t]*What changed[ \t]*$([\s\S]*?)(?=^##[ \t]|(?![\s\S]))/im.exec(s)
  if (!m) return []
  const lines = m[1].split('\n').map((l) => l.trim()).filter((l) => l && !/^Live check:/i.test(l) && !/^[-*][ \t]+\[[ xX]\]/.test(l))
  const bullets = lines.filter((l) => /^([-*]|\d+\.)[ \t]+/.test(l)).map((l) => l.replace(/^([-*]|\d+\.)[ \t]+/, ''))
  return bullets.length ? bullets : lines
}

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

const ghOne = (path: string) => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 1 << 26 }))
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
async function watchNavigations(base: string, token: string, deadline: number) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), Math.max(1_000, deadline - Date.now()))
  const seen: string[] = []
  let from = -1, broken = false, got = false, ready: () => void
  const isReady = new Promise<void>((r) => { ready = r })
  const r = await fetch(`${base}/events`, { headers: { 'x-engine-token': token, 'x-driver-id': 'post-merge-check' }, signal: ac.signal })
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
async function engine(base: string, token: string, deadline: number, path: string, body?: object, ms = 180_000) {
  const r = await fetch(`${base}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-engine-token': token, 'x-driver-id': 'post-merge-check', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(Math.max(1_000, Math.min(ms, deadline - Date.now()))),
  })
  let j: any = null
  try { j = await r.json() } catch { /* not JSON: treated as a failure, never printed */ }
  return { status: r.status, j }
}

async function runCheck(base: string, token: string, deadline: number, c: Check): Promise<Result> {
  const call = (path: string, body?: object, ms?: number) => engine(base, token, deadline, path, body, ms)
  const infra = (reason: string): Result => ({ kind: 'infra', reason, evidence: '' })
  const open = await call('/tab', { op: 'open', url: `${SITE}${c.path}`, owner: 'post-merge-check' })
  if (open.status !== 200 || open.j?.ok === false) return infra(`could not open the page (${httpWhy(open)})`)
  try {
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
      const nav = await watchNavigations(base, token, deadline).catch(() => null)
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
    const ev = await call('/eval', { expression: `document.body.innerText.includes(${JSON.stringify(c.expected)})` }, 30_000)
    if (ev.status !== 200 || ev.j?.ok !== true) return infra(`could not read the page text (${httpWhy(ev)})`)
    const shot = await call('/shot', {}, 60_000).catch(() => null)
    const evidence = [actEvidence, shot?.status === 200 ? evidenceMd(shot.j?.evidence, base, 'page', false) : ''].filter(Boolean).join('\n')
    return ev.j.value === 'true' ? { kind: 'pass', reason: 'expected text found', evidence } : { kind: 'mismatch', reason: 'expected text not found', evidence }
  } finally {
    await call('/tab', { op: 'close' }, 30_000).catch(() => {})
  }
}

/** Stops starting new checks when less than this is left; a check's calls are cut to the deadline anyway. */
const CHECK_RESERVE_MS = 120_000

/**
 * Runs the due PRs' Live check lines and posts the results. No marker, and no comment at all, when the engine
 * never came up or every check failed on the engine, so the next deploy retries. The issue hears "did not match"
 * only for real mismatches.
 */
export async function runLive({ due, sha, token, post, issueClosed, close = () => {}, base = ENGINE, deadline, healthUntil, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)) }: {
  due: any[]; sha: string; token: string; post: (n: number, body: string) => unknown; issueClosed: (n: number) => boolean
  close?: (n: number, body: string) => void
  base?: string; deadline: number; healthUntil: number; sleep?: (ms: number) => Promise<unknown>
}) {
  // A stopped engine boots on the first request (about 2 minutes).
  let healthy = false
  while (!healthy) {
    healthy = await fetch(`${base}/health`, { signal: AbortSignal.timeout(30_000) }).then((r) => r.ok).catch(() => false)
    if (healthy || Date.now() >= healthUntil) break
    await sleep(10_000)
  }
  if (!healthy) return console.log(`The engine did not come up; nothing posted, ${due.length} PR(s) retry on the next deploy.`)
  for (const p of due) {
    if (deadline - Date.now() < CHECK_RESERVE_MS) { console.log(`Time budget spent; PR #${p.number} and later retry on the next deploy.`); break }
    const issue = linkedIssue(p)
    const results: { c: Check; r: Result }[] = []
    for (const [i, c] of parseLiveChecks(p.body).entries()) {
      const refused = liveCheckRefusal(c.path) ?? (/key|secret|token|credential|password|settings|admin/i.test(c.instruction) ? 'refused: the instruction names keys or a refused page' : null)
      const r: Result = refused ? { kind: 'refused', reason: `not run: ${refused}`, evidence: '' }
        : deadline - Date.now() < CHECK_RESERVE_MS ? { kind: 'infra', reason: 'not run: the time budget ran out', evidence: '' }
        : await runCheck(base, token, deadline, c).catch((e) => ({ kind: 'infra' as const, reason: `engine call failed (${(e as Error).name})`, evidence: '' }))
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
  await runLive({
    due, sha, token, post: comment, deadline: start + RUN_BUDGET_MS, healthUntil: Date.now() + 300_000,
    close: (n, body) => { comment(n, body); ghSend('PATCH', `repos/${REPO}/issues/${n}`, { state: 'closed', state_reason: 'completed' }) },
    issueClosed: (n) => ghOne(`repos/${REPO}/issues/${n}`).state === 'closed',
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (f: string) => { const i = process.argv.indexOf(f); return i > 0 ? process.argv[i + 1] : undefined }
  if (arg('--proof')) proof(+arg('--proof')!)
  else if (arg('--live')) live(arg('--live')!).catch((e) => { console.error(`live check failed: ${(e as Error).message}`); process.exitCode = 1 })
  else console.log('usage: post-merge-check.ts --proof <pr> | --live <deployed sha>')
}
