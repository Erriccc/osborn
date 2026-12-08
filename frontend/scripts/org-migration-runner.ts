// Org-migration runner (#864, part of #507): the unattended stepper, started by the "org-migration" workflow.
// Reports by comments on the migration issue (counts and gate prompts only; details stay in the workflow log). Env:
//   FLY_SRC_TOKEN, FLY_DST_TOKEN, SRC_ORG        the two Fly org tokens and the source org slug
//   NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY     the rows the cutover flips
//   GITHUB_TOKEN, GITHUB_REPO, ISSUE             where notices go
//   APPROVE (confirm,cutover)  ONLY (comma list of source apps)  NAMEMAP (JSON object of strings)
import { runMigration, publicText, type GatedStep } from '../src/lib/org-migration-runner'
import { GITHUB_API } from '../src/lib/github-app-token'
import { ghJson } from '../src/lib/github-issue-mirror'
import { liveDeps } from '../src/lib/org-migration-fleet'
import { supabaseCutoverStore } from '../src/lib/org-migration-store'
import { serviceClient } from '../src/lib/sandbox-claims'
import type { NameMap } from '../src/lib/org-migration'

const env = (k: string) => (process.env[k] ?? '').trim()
const need = (k: string) => env(k) || (() => { throw new Error(`${k} is not set`) })()

async function comment(text: string) {
  const res = await fetch(`${GITHUB_API}/repos/${need('GITHUB_REPO')}/issues/${need('ISSUE')}/comments`, {
    method: 'POST',
    headers: ghJson(need('GITHUB_TOKEN')),
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ body: `Org migration runner: ${text}` }),
  })
  if (!res.ok) console.error(`comment failed (HTTP ${res.status})`)
}

const secrets = () => ['FLY_SRC_TOKEN', 'FLY_DST_TOKEN', 'SUPABASE_SERVICE_ROLE_KEY', 'GITHUB_TOKEN'].map(env)

async function main() {
  const approved = new Set(env('APPROVE').split(',').map((s) => s.trim()).filter((s): s is GatedStep => s === 'confirm' || s === 'cutover'))
  const only = env('ONLY') ? env('ONLY').split(',').map((s) => s.trim()).filter(Boolean) : undefined
  const namemap: NameMap = env('NAMEMAP') ? JSON.parse(env('NAMEMAP')) : {}
  if (!namemap || typeof namemap !== 'object' || Array.isArray(namemap) || Object.values(namemap).some((v) => typeof v !== 'string')) throw new Error('NAMEMAP must be a JSON object of app names')
  const key = need('SUPABASE_SERVICE_ROLE_KEY')
  const sb = serviceClient()
  if (!sb) throw new Error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set')
  const deps = liveDeps()
  const tokens = { src: need('FLY_SRC_TOKEN'), dst: need('FLY_DST_TOKEN') }
  const result = await runMigration({
    deps,
    tokens,
    srcOrg: need('SRC_ORG'),
    approved,
    only,
    notify: (n) => { console.log(`[${n.kind}] ${n.text}`); return comment(n.text) },
    cutover: {
      store: supabaseCutoverStore(sb), secret: key, namemap,
      // The runner cannot see the Railway deploy: this only checks that the machines the rows will name still exist in the new org. The cutover approval covers the deploy (the gate text names its env).
      deployLive: async (items) => items.length === 0 || (await Promise.all(items.slice(0, 3).map((it) => deps.fly('GET', `/apps/${it.to}/machines`, tokens.dst)))).every((r) => r.status === 200 && Array.isArray(r.data) && r.data.length > 0),
    },
  })
  // The public log gets the status and counts only: a result carries user ids (rows) and app names.
  console.log(`org-migration: ${result.status}${result.status === 'failed' ? ` at ${result.at}: ${publicText(result.reason, secrets())}` : result.status === 'paused' ? ` at ${result.at}` : ''}`)
  if (result.status === 'failed') process.exit(1)
}
main().catch(async (e) => {
  const msg = publicText(e instanceof Error ? e.message : String(e), secrets())
  console.error(msg)
  await comment(`could not start: ${msg}`).catch(() => {})
  process.exit(1)
})
