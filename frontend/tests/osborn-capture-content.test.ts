// Run: cd frontend && npx --yes tsx tests/osborn-capture-content.test.ts
// Spec (#583): an `osborn_report` item (mid-call Osborn problem captured by the agent) keeps its scrubbed
// evidence body, files only to Erriccc/osborn and never when security-sounding, and renders as a
// `[captured]` issue with the evidence quoted, mentions defused, labelled follow-through + user-report.
import { cleanItem, mayFile } from '../src/lib/follow-through'
import { buildCaptureContent } from '../src/lib/github-issue-mirror'

const results: [string, boolean, string?][] = []
function t(name: string, fn: () => void) {
  try { fn(); results.push([name, true]) } catch (e: any) { results.push([name, false, String(e.message).slice(0, 400)]) }
}
const ok = (c: any, m: string) => { if (!c) throw new Error(m) }
const eq = (a: any, b: any, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`)

const raw = (over: any = {}) => ({ key: 'abcdef012345', kind: 'osborn_report', text: 'Voice cuts out mid reply', body: 'TTS stopped after 3 words', source: 'explicit', origin: 'tool', ...over })

t('cleanItem keeps body for osborn_report', () => {
  const it: any = cleanItem(raw())
  ok(it, 'item dropped')
  eq(it.kind, 'osborn_report', 'kind')
  eq(it.body, 'TTS stopped after 3 words', 'body')
})
t('cleanItem scrubs paths and emails in body and caps it at 1200', () => {
  const it: any = cleanItem(raw({ body: 'see /home/alice/code/x.ts and alice@example.com ' + 'z'.repeat(3000) }))
  ok(it, 'item dropped')
  ok(!it.body.includes('/home/alice'), 'path left')
  ok(!it.body.includes('alice@example.com'), 'email left')
  ok(it.body.includes('<path>') && it.body.includes('<email>'), 'placeholders missing')
  ok(it.body.length <= 1200, 'body too long: ' + it.body.length)
})
t('mayFile: osborn_report only to Erriccc/osborn (case-insensitive)', () => {
  const it: any = cleanItem(raw())
  eq(mayFile(it, false, 'Erriccc/osborn'), true, 'own repo')
  eq(mayFile(it, true, 'Erriccc/osborn'), true, 'own repo private flag')
  eq(mayFile(it, false, 'erriccc/OSBORN'), true, 'case-insensitive')
  eq(mayFile(it, false, 'someone/else'), false, 'other repo')
  eq(mayFile(it, true, 'someone/else'), false, 'other private repo')
  eq(mayFile(it, false, 'Erriccc/osborn-fork'), false, 'near-miss repo')
})
t('mayFile: security-sounding text or body is held', () => {
  const a: any = cleanItem(raw({ text: 'Auth bypass vulnerability in token check' }))
  const b: any = cleanItem(raw({ body: 'Found an exposed secret key and a remote code execution path' }))
  eq(mayFile(a, false, 'Erriccc/osborn'), false, 'text')
  eq(mayFile(b, false, 'Erriccc/osborn'), false, 'body')
})
t('buildCaptureContent: title, quoted evidence, defused mentions, fingerprint, labels', () => {
  const it: any = cleanItem(raw({ body: 'line one\nping @octocat please\nline three' }))
  const c = buildCaptureContent(it)
  ok(c.title.startsWith('[captured] '), 'title: ' + c.title)
  ok(c.title.includes('Voice cuts out mid reply'), 'title text')
  ok(/evidence/i.test(c.body), 'Evidence heading')
  ok(/^> line one/m.test(c.body) && /^> .*line three/m.test(c.body), 'quoted lines')
  ok(!/(^|[^`\w])@octocat/.test(c.body.replace(/@​/g, '')) || !c.body.includes('@octocat'), 'mention live')
  ok(c.body.includes('<!--'), 'fingerprint comment')
  eq(c.labels, ['follow-through', 'user-report'], 'labels')
})

let failed = 0
for (const [name, pass, err] of results) {
  console.log(`${pass ? '✅' : '❌'} ${name}${err ? ` — ${err}` : ''}`)
  if (!pass) failed++
}
console.log(`\n${results.length - failed}/${results.length} passed`)
if (failed) process.exit(1)
