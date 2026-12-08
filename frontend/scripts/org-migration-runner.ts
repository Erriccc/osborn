// Org-migration runner (#864, part of #507): the unattended stepper, started by the "org-migration" workflow.
// Reports by comments on the migration issue (counts and gate prompts only; details stay in the workflow log). Env:
//   FLY_SRC_TOKEN, FLY_DST_TOKEN, SRC_ORG        the two Fly org tokens and the source org slug
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY      the rows the cutover flips
//   GITHUB_TOKEN, GITHUB_REPO, ISSUE             where notices go
//   APPROVE (confirm,cutover)  ONLY (comma list of source apps)  NAMEMAP (JSON object of strings)
import { createClient } from '@supabase/supabase-js'
import { runMigration, type GatedStep } from '../src/lib/org-migration-runner'
import { liveDeps } from '../src/lib/org-migration-fleet'
import { supabaseCutoverStore, type RowClient } from '../src/lib/org-migration-store'
import type { NameMap } from '../src/lib/org-migration'

const env = (k: string) => (process.env[k] ?? '').trim()
const need = (k: string) => env(k) || (() => { throw new Error(`${k} is not set`) })()

async function comment(text: string) {
  const res = await fetch(`https://api.github.com/repos/${need('GITHUB_REPO')}/issues/${need('ISSUE')}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${need('GITHUB_TOKEN')}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: `Org migration runner: ${text}` }),
  })
  if (!res.ok) console.error(`comment failed (HTTP ${res.status})`)
}

async function main() {
  const approved = new Set(env('APPROVE').split(',').map((s) => s.trim()).filter((s): s is GatedStep => s === 'confirm' || s === 'cutover'))
  const only = env('ONLY') ? env('ONLY').split(',').map((s) => s.trim()).filter(Boolean) : undefined
  const namemap: NameMap = env('NAMEMAP') ? JSON.parse(env('NAMEMAP')) : {}
  if (!namemap || typeof namemap !== 'object' || Array.isArray(namemap) || Object.values(namemap).some((v) => typeof v !== 'string')) throw new Error('NAMEMAP must be a JSON object of app names')
  const key = need('SUPABASE_SERVICE_ROLE_KEY')
  const sb = createClient(need('SUPABASE_URL'), key, { auth: { persistSession: false } })
  const result = await runMigration({
    deps: liveDeps(),
    tokens: { src: need('FLY_SRC_TOKEN'), dst: need('FLY_DST_TOKEN') },
    srcOrg: need('SRC_ORG'),
    approved,
    only,
    notify: (n) => { console.log(`[${n.kind}] ${n.text}`); return comment(n.text) },
    cutover: { store: supabaseCutoverStore(sb as unknown as RowClient), secret: key, namemap },
  })
  console.log(`org-migration: ${JSON.stringify(result)}`)
  if (result.status === 'failed') process.exit(1)
}
main().catch(async (e) => {
  const msg = e instanceof Error ? e.message : String(e)
  console.error(msg)
  await comment(`could not start: ${msg.replace(/\bosborn-[\w-]+/g, '[app]')}`).catch(() => {})
  process.exit(1)
})
