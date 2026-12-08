// Run: cd frontend && npx --yes tsx tests/storage-private.test.ts
// Spec (#971): the osborn-storage bucket is private with per-user policies (migration 030),
// and no reader builds a public URL.
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(__dirname, '..')
const results: [string, boolean, string?][] = []
async function t(name: string, fn: () => any) {
  try { await fn(); results.push([name, true]) } catch (e: any) { results.push([name, false, String(e.message).slice(0, 400)]) }
}
const ok = (c: any, m: string) => { if (!c) throw new Error(m) }
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')

;(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:9'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key'
  const sql = read('supabase/migrations/030_storage_private_per_user.sql')

  await t('migration makes the bucket private', () => {
    ok(/update storage\.buckets\s+set public = false\s+where id = 'osborn-storage'/i.test(sql), 'sets public = false')
  })
  await t('migration scopes select/insert/update/delete to the owner folder and grants nothing to anon', () => {
    for (const op of ['select', 'insert', 'update', 'delete']) {
      ok(new RegExp(`for ${op} to authenticated`, 'i').test(sql), `${op} policy for authenticated`)
    }
    ok(/\(storage\.foldername\(name\)\)\[1\] = auth\.uid\(\)::text/.test(sql), 'owner folder check')
    ok(!/to anon|to public/i.test(sql), 'no anon/public policy')
  })
  await t('no frontend source builds a public storage URL', () => {
    const hits: string[] = []
    const walk = (d: string) => {
      for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) {
        const rel = `${d}/${e.name}`
        if (e.isDirectory()) walk(rel)
        else if (/\.(ts|tsx)$/.test(e.name) && /getPublicUrl|object\/public\/osborn-storage/.test(read(rel))) hits.push(rel)
      }
    }
    walk('src')
    ok(hits.length === 0, `public URL used in ${hits.join(', ')}`)
  })
  await t('upload route takes the owner from the session and refuses an unsigned caller without a service key', () => {
    const src = read('src/app/api/upload/route.ts')
    ok(/user \? user\.id : 'guest'/.test(src), 'owner is the session user or guest')
    ok(!/form\.get\('userId'\)/.test(src), 'form userId is ignored')
    ok(/status: 401/.test(src), '401 without a session or service key')
  })
  await t('log uploads land under the owner id', () => {
    ok(read('src/app/api/report/route.ts').includes('${user.id}/bug-logs/'), 'bug logs')
    ok(read('src/app/api/sandbox/route.ts').includes('${user.id}/logs/'), 'sandbox logs')
  })
  await t('serviceStorageClient is null without a service key', async () => {
    const { serviceStorageClient } = await import('../src/lib/storage-url')
    delete process.env.SUPABASE_SERVICE_ROLE_KEY
    ok(serviceStorageClient() === null, 'null without key')
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'
    ok(serviceStorageClient() !== null, 'client with key')
  })
  await t('signPath returns the signed url, null on error', async () => {
    const { signPath } = await import('../src/lib/storage-url')
    const mk = (res: any) => ({ storage: { from: () => ({ createSignedUrl: async () => res }) } }) as any
    ok(await signPath(mk({ data: { signedUrl: 'https://x/sign' }, error: null }), 'a/b') === 'https://x/sign', 'url')
    ok(await signPath(mk({ data: null, error: { message: 'no' } }), 'a/b') === null, 'null on error')
  })

  let failed = 0
  for (const [name, pass, err] of results) {
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${err ? `\n      ${err}` : ''}`)
    if (!pass) failed++
  }
  console.log(`\n${results.length - failed}/${results.length} passed`)
  process.exit(failed ? 1 : 0)
})()
