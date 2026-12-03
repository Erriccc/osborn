// Run: cd frontend && npx --yes tsx tests/storage-mime-types.test.ts
// Spec (#789): migration 025's allowed_mime_types on osborn-storage admits every type the app
// writes there: the chat picker's wildcards, the agent's artifact uploads, favorites, logs.
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(__dirname, '..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
const results: [string, boolean, string?][] = []
function t(name: string, fn: () => void) {
  try { fn(); results.push([name, true]) } catch (e: any) { results.push([name, false, String(e.message).slice(0, 400)]) }
}
const ok = (c: any, m: string) => { if (!c) throw new Error(m) }

const allowed = [...read('supabase/migrations/025_storage_allowed_mime_types.sql').matchAll(/'([a-z0-9.+-]+\/[a-z0-9.+*-]+)'/gi)].map((m) => m[1])
const admits = (mime: string) => allowed.some((a) => a.endsWith('/*') ? mime.startsWith(a.slice(0, -1)) : a === mime)

t('the migration lists types', () => ok(allowed.length > 5, `parsed ${allowed.length}`))

t('the chat picker wildcards are admitted', () => {
  const accept = read('src/components/voice/TextInput.tsx').match(/const ACCEPT = `([^`]+)`/)
  ok(accept, 'ACCEPT found')
  for (const w of accept![1].split(',').filter((a) => a.endsWith('/*'))) ok(allowed.includes(w), `${w} missing`)
})

t('the agent artifact types are admitted', () => {
  const src = fs.readFileSync(path.join(root, '../agent/src/index.ts'), 'utf8')
  const block = src.match(/const mimeByExt: Record<string, string> = \{([^}]+)\}/)
  ok(block, 'mimeByExt found')
  for (const m of block![1].matchAll(/'([^']+\/[^']+)'/g)) ok(admits(m[1]), `${m[1]} missing`)
})

t('favorites, logs and untyped files are admitted', () => {
  for (const m of ['application/json', 'text/plain', 'application/octet-stream', 'video/mp2t', 'application/rls-services+xml']) ok(admits(m), `${m} missing`)
})

let failed = 0
for (const [name, pass, err] of results) {
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${err ? `\n      ${err}` : ''}`)
  if (!pass) failed++
}
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
