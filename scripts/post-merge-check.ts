// Post-merge proof (docs/issue-flow.md "After merge"). No model call; never closes, labels or triggers.
//   --proof <pr>   merged agent PR (auto/* branch): one "Prove on live" checklist comment on the PR.
//   --live <sha>   after a website deploy of <sha>: run each merged PR's `Live check:` lines on the
//                  hosted browser engine and post the evidence on the PR and its issue.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { REPO } from '../frontend/src/lib/github-issue-mirror.js'
import { BOT, gh, ghSend, quote } from './issue-sweep.js'

export const SITE = 'https://www.voice-native.com'
export const ENGINE = (process.env.OSBORN_ENGINE_URL || 'https://osborn-voice-e2e-k.fly.dev/control').replace(/\/+$/, '')
export const PROOF_MARKER = '<!-- post-merge-proof -->'
export const LIVE_MARKER = '<!-- live-check-result -->'
const DENY = ['/settings', '/admin', '/api', '/auth', '/dev', '/browser', '/test-skill']

const noComments = (s: string) => String(s ?? '').replace(/<!--[\s\S]*?-->/g, '')
const bare = (s: string) => s.trim().replace(/^`+|`+$/g, '').trim()

/** `Live check: <path> | <instruction> | <expected text>` lines (HTML comments ignored, so the template's example never counts). */
export function parseLiveChecks(body: string) {
  return [...noComments(body).matchAll(/^[ \t]*(?:[-*][ \t]+)?Live check:[ \t]*([^|\n]+)\|([^|\n]*)\|([^\n]+)$/gim)]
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

/** Our own marker comment: the bot's, since anyone can paste a marker into a comment. */
const hasMarker = (n: number, marker: string) =>
  gh(`repos/${REPO}/issues/${n}/comments?per_page=100`).some((c) => c.user?.login === BOT && String(c.body ?? '').includes(marker))

/** The issue a PR works on: its auto/<n>-* branch, else the first Fixes|Closes|Resolves|Refs #n (as agent-ci-retry and the prompt). */
export function linkedIssue(pr: { head?: { ref?: string }; body?: string }): number | null {
  const b = /^auto\/(\d+)-/.exec(pr.head?.ref ?? '')
  if (b) return +b[1]
  const m = /\b(?:Fixes|Closes|Resolves|Refs):?\s+#(\d+)\b/i.exec(pr.body ?? '')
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

/** Only links the engine itself served (signed /media links). */
const engineLink = (u: unknown) => (typeof u === 'string' && u.startsWith(`${new URL(ENGINE).origin}/`) && !/\s|\)/.test(u) ? u : null)
const evidenceMd = (e: any, label: string) => {
  const shot = engineLink(e?.screenshot), clip = engineLink(e?.clip)
  return [shot ? `![${label} screenshot](${shot})` : null, clip ? `[${label} video (mp4)](${clip})` : null].filter(Boolean).join('\n')
}

async function engine(token: string, path: string, body?: object, ms = 180_000) {
  const r = await fetch(`${ENGINE}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-engine-token': token, 'x-driver-id': 'post-merge-check', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(ms),
  })
  let j: any = null
  try { j = await r.json() } catch { /* not JSON: treated as a failure, never printed */ }
  return { status: r.status, j }
}

async function runCheck(token: string, c: { path: string; instruction: string; expected: string }) {
  const open = await engine(token, '/tab', { op: 'open', url: `${SITE}${c.path}`, owner: 'post-merge-check' })
  if (open.status !== 200 || open.j?.ok === false) return { ok: false, reason: `could not open the page (HTTP ${open.status}${open.j?.code ? `, ${quote(open.j.code, 40)}` : ''})`, evidence: '' }
  // The action may navigate: post no evidence unless the tab is still on an allowed page of the site.
  const away = async () => {
    const at = await engine(token, '/eval', { expression: 'location.href' }, 30_000)
    const href = typeof at.j?.value === 'string' ? at.j.value : ''
    return href.startsWith(`${SITE}/`) ? liveCheckRefusal(href.slice(SITE.length)) : 'left www.voice-native.com'
  }
  let evidence = ''
  if (c.instruction) {
    const act = await engine(token, '/act', { instruction: c.instruction })
    evidence = evidenceMd(act.j?.evidence, 'action')
    if (act.status !== 200 || act.j?.ok !== true) {
      const reason = `the action did not complete (HTTP ${act.status}${act.j?.code ? `, ${quote(act.j.code, 40)}` : ''})`
      return { ok: false, reason, evidence: (await away()) ? '' : evidence }
    }
  }
  const moved = await away()
  if (moved) return { ok: false, reason: `evidence withheld, the page moved (${moved})`, evidence: '' }
  const ev = await engine(token, '/eval', { expression: `document.body.innerText.includes(${JSON.stringify(c.expected)})` }, 30_000)
  const shot = await engine(token, '/shot', {}, 60_000)
  evidence = [evidence, evidenceMd(shot.j?.evidence, 'page')].filter(Boolean).join('\n')
  if (ev.j?.ok !== true) return { ok: false, reason: 'could not read the page text', evidence }
  return ev.j.value === 'true' ? { ok: true, reason: 'expected text found', evidence } : { ok: false, reason: 'expected text not found', evidence }
}

async function live(sha: string) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('--live needs the deployed commit sha')
  const since = Date.now() - 7 * 864e5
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
  // A stopped engine boots on the first request (about 2 minutes).
  const until = Date.now() + 300_000
  while (Date.now() < until) {
    const h = await fetch(`${ENGINE}/health`, { signal: AbortSignal.timeout(30_000) }).then((r) => r.ok).catch(() => false)
    if (h) break
    await new Promise((r) => setTimeout(r, 10_000))
  }
  for (const p of due) {
    const issue = linkedIssue(p)
    const rows = []
    let failed = 0
    for (const [i, c] of parseLiveChecks(p.body).entries()) {
      const refused = liveCheckRefusal(c.path) ?? (/key|secret|token|credential|password|settings|admin/i.test(c.instruction) ? 'refused: the instruction names keys or a refused page' : null)
      const r = refused ? { ok: false, reason: `not run: ${refused}`, evidence: '' } : await runCheck(token, c).catch((e) => ({ ok: false, reason: `engine call failed (${(e as Error).name})`, evidence: '' }))
      if (!r.ok) failed++
      console.log(`PR #${p.number} check ${i + 1}: ${r.ok ? 'pass' : 'fail'}`)
      rows.push(`- [${r.ok ? 'x' : ' '}] \`${quote(c.path, 200)}\` expects "${quote(c.expected, 200)}": ${r.ok ? 'pass' : 'FAIL'}, ${r.reason}${r.evidence ? `\n\n${r.evidence.split('\n').map((l) => `  ${l}`).join('\n')}\n` : ''}`)
    }
    const head = `**Live check after deploy** of ${sha.slice(0, 7)} for #${p.number}: ${failed ? `${failed} of ${rows.length} did not match` : `all ${rows.length} passed`} on ${SITE}.`
    comment(p.number, [LIVE_MARKER, head, ...rows].join('\n'))
    if (issue && issue !== p.number) {
      const closed = ghOne(`repos/${REPO}/issues/${issue}`).state === 'closed'
      const note = !failed ? 'Evidence from the live build; the owner decides whether to close.'
        : closed ? 'The fix did not match on the live build. This issue was closed by the merge; nothing here reopens it, the owner decides.'
        : 'The fix did not match on the live build; this issue stays open until it does.'
      comment(issue, [head, note, ...rows].join('\n'))
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (f: string) => { const i = process.argv.indexOf(f); return i > 0 ? process.argv[i + 1] : undefined }
  if (arg('--proof')) proof(+arg('--proof')!)
  else if (arg('--live')) live(arg('--live')!).catch((e) => { console.error(`live check failed: ${(e as Error).message}`); process.exitCode = 1 })
  else console.log('usage: post-merge-check.ts --proof <pr> | --live <deployed sha>')
}
