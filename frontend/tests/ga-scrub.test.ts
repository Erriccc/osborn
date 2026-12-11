// Run: cd frontend && npx --yes tsx tests/ga-scrub.test.ts
// Spec (#1044): the GA4 tag sends Google only origin + path. No query string
// (chat URLs carry ?session=<uuid>&workingDirectory=), no hash, ids and user
// handles in the path become placeholders, and referrers are scrubbed the same
// way (cross-site: origin only).
import { scrubLocation, scrubPath, scrubReferrer } from '../src/lib/ga-scrub'

const results: [string, boolean, string?][] = []
function t(name: string, fn: () => void) {
  try { fn(); results.push([name, true]) } catch (e: any) { results.push([name, false, String(e.message).slice(0, 600)]) }
}
const ok = (c: any, m: string) => { if (!c) throw new Error(m) }
const eq = (a: any, b: any, m: string) => ok(a === b, `${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`)

const O = 'https://www.voice-native.com'
const UUID = '3f2b8c1e-9a4d-4e2f-8b1a-0c9d7e6f5a4b'

t('query string is dropped', () => {
  eq(scrubPath(`/chat?session=${UUID}&workingDirectory=%2Fworkspace`), '/chat', 'chat url')
})
t('hash is dropped', () => {
  eq(scrubPath('/settings#token=abc'), '/settings', 'hash')
})
t('uuid segment becomes :id', () => {
  eq(scrubPath(`/view/${UUID}/files`), '/view/:id/files', 'uuid')
  eq(scrubPath('/x/0123456789abcdef0123'), '/x/:id', 'long hex')
  eq(scrubPath('/x/someone%40example.com'), '/x/:id', 'email')
})
t('user-data routes get placeholders', () => {
  eq(scrubPath('/library/abc'), '/library/:id', 'library')
  eq(scrubPath('/p/alice'), '/p/:handle', 'profile')
  eq(scrubPath('/p/alice/my-post'), '/p/:handle/:slug', 'profile item')
  eq(scrubPath('/s/stream'), '/s/:slug', 'streamer page')
})
t('normal paths are untouched', () => {
  eq(scrubPath('/'), '/', 'root')
  eq(scrubPath('/dashboard'), '/dashboard', 'dashboard')
  eq(scrubPath('/use-cases/voice-coding'), '/use-cases/voice-coding', 'static slug')
  eq(scrubLocation(O, '/pricing'), `${O}/pricing`, 'location')
})
t('referrer: same-site scrubbed, cross-site origin only, junk empty', () => {
  eq(scrubReferrer(`${O}/chat?session=${UUID}#x`, O), `${O}/chat`, 'same-site')
  eq(scrubReferrer('https://www.google.com/search?q=secret', O), 'https://www.google.com', 'cross-site')
  eq(scrubReferrer('', O), '', 'empty')
  eq(scrubReferrer('not a url', O), '', 'unparseable')
})

let failed = 0
for (const [name, pass, err] of results) {
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${err ? `\n      ${err}` : ''}`)
  if (!pass) failed++
}
console.log(`\n${results.length - failed}/${results.length} passed`)
if (failed) process.exit(1)
