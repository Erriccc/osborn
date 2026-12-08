// Org-migration runner (#864, part of #507): the unattended stepper, started by the "org-migration" workflow.
// Reports by comments on the migration issue (progress, gated-step prompts, the result). Env:
//   FLY_SRC_TOKEN, FLY_DST_TOKEN, SRC_ORG        the two Fly org tokens and the source org slug
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY      the rows the cutover flips (REST, no install)
//   GITHUB_TOKEN, GITHUB_REPO, ISSUE             where notices go
//   APPROVE (confirm,cutover)  ONLY (comma list of source apps)  NAMEMAP (JSON)
import type { MigrationDeps } from '../frontend/src/lib/org-migration-fleet'
import { runMigration, type GatedStep } from '../frontend/src/lib/org-migration-runner'
import type { CutoverStore, InstanceRow, NameMap, PoolRow } from '../frontend/src/lib/org-migration'

const env = (k: string) => (process.env[k] ?? '').trim()
const need = (k: string) => env(k) || (() => { throw new Error(`${k} is not set`) })()

const base = need('SUPABASE_URL').replace(/\/+$/, '') + '/rest/v1'
const key = need('SUPABASE_SERVICE_ROLE_KEY')
async function rest(method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(base + path, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`database ${method} ${path.split('?')[0]} failed (HTTP ${res.status})`)
  return method === 'GET' ? res.json() : null
}
const store: CutoverStore = {
  listInstances: () => rest('GET', '/instances?select=user_id,sandbox_id,server_url,sandbox_url,instance_type,sandbox_status,status') as Promise<InstanceRow[]>,
  updateInstance: (id, patch) => rest('PATCH', `/instances?user_id=eq.${encodeURIComponent(id)}`, patch),
  listPool: () => rest('GET', '/machine_pool?select=id,app_name') as Promise<PoolRow[]>,
  updatePool: (id, name) => rest('PATCH', `/machine_pool?id=eq.${encodeURIComponent(String(id))}`, { app_name: name }),
}

const repo = need('GITHUB_REPO')
const issue = need('ISSUE')
async function comment(text: string) {
  const res = await fetch(`https://api.github.com/repos/${repo}/issues/${issue}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${need('GITHUB_TOKEN')}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: `Org migration runner: ${text}` }),
  })
  if (!res.ok) console.error(`comment failed (HTTP ${res.status})`)
}

const approved = new Set(env('APPROVE').split(',').map((s) => s.trim()).filter((s): s is GatedStep => s === 'confirm' || s === 'cutover'))
const only = env('ONLY') ? env('ONLY').split(',').map((s) => s.trim()).filter(Boolean) : undefined
const namemap: NameMap = env('NAMEMAP') ? JSON.parse(env('NAMEMAP')) : {}

const deps: MigrationDeps = {
  fly: async (method, path, token, body) => {
    const res = await fetch(`https://api.machines.dev/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(180_000),
    })
    const text = await res.text()
    let data: any = text
    try { data = JSON.parse(text) } catch { /* keep text */ }
    return { status: res.status, data }
  },
  ping: async (url) => { await fetch(url, { signal: AbortSignal.timeout(10_000) }) },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
}

async function main() {
const result = await runMigration({
  deps,
  tokens: { src: need('FLY_SRC_TOKEN'), dst: need('FLY_DST_TOKEN') },
  srcOrg: need('SRC_ORG'),
  approved,
  only,
  notify: (n) => comment(n.text),
  // The cutover gate's approval is the owner saying the new Railway env is deployed; commitCutover still refuses without a valid backup.
  cutover: { store, secret: key, deployLive: async () => true, namemap },
})
console.log(`org-migration: ${result.status}`)
if (result.status === 'failed') process.exit(1)
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
