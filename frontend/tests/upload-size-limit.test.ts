// Run: cd frontend && npx --yes tsx tests/upload-size-limit.test.ts
// Spec (#776): the client upload cap (MAX_UPLOAD_BYTES in lib/supabase.ts) equals the
// osborn-storage bucket's file_size_limit set by migration 024, and uploadFile refuses
// an oversized file with a clear message before any network call.
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(__dirname, '..')
const results: [string, boolean, string?][] = []
async function t(name: string, fn: () => any) {
  try { await fn(); results.push([name, true]) } catch (e: any) { results.push([name, false, String(e.message).slice(0, 400)]) }
}
const ok = (c: any, m: string) => { if (!c) throw new Error(m) }

;(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:9'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key'
  const { MAX_UPLOAD_BYTES, uploadFile } = await import('../src/lib/supabase')

  await t('client cap matches the bucket file_size_limit in migration 024', () => {
    const sql = fs.readFileSync(path.join(root, 'supabase/migrations/024_storage_file_size_limit.sql'), 'utf8')
    const m = sql.match(/file_size_limit\s*=\s*(\d+)/)
    ok(m, 'migration sets file_size_limit')
    ok(Number(m![1]) === MAX_UPLOAD_BYTES, `bucket ${m![1]} vs client ${MAX_UPLOAD_BYTES}`)
  })

  await t('an oversized file is refused before upload, naming the limit', async () => {
    const big = { name: 'repro.mp4', size: MAX_UPLOAD_BYTES + 1, type: 'video/mp4' } as unknown as File
    const r = await uploadFile(big, 'videos')
    ok(!r.success, 'should fail')
    ok(/repro\.mp4 is 50\.0 MB; the limit is 50 MB/.test(r.error || ''), `error was: ${r.error}`)
  })

  let failed = 0
  for (const [name, pass, err] of results) {
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${err ? `\n      ${err}` : ''}`)
    if (!pass) failed++
  }
  console.log(`\n${results.length - failed}/${results.length} passed`)
  process.exit(failed ? 1 : 0)
})()
