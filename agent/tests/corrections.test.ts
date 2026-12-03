// Corrections: parse CORRECTION lines, count repeats across sessions, open a ledger item once repeated.
// Run: npx tsx agent/tests/corrections.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'corrections-home-'))
process.env.CLAUDE_CONFIG_DIR = join(home, '.claude')
process.env.OSBORN_HOME = join(home, '.osborn')

const { parseCorrectionLines, stripCorrectionsForSkill, correctionKey, recordCorrections, correctionCounts, noteCorrections } =
  await import('../src/corrections.js')
const { getLoopsPath, readLoopRecordsAt } = await import('../src/loops-ledger.js')

let pass = 0
const t = async (name: string, fn: () => unknown) => {
  try { await fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}

const dir = mkdtempSync(join(tmpdir(), 'corrections-'))
let n = 0
const fresh = () => join(dir, `c${++n}.jsonl`)
const one = { wrong: 'used tabs', wanted: 'use two spaces' }
const line = 'CORRECTION: turn=3 | WRONG: used tabs | WANTED: use two spaces'
const project = join(dir, 'proj')
mkdirSync(project)
const ledger = (sid: string, cwd = project) => readLoopRecordsAt(getLoopsPath(sid, cwd)).filter((r) => r.kind === 'correction')

await t('parser reads well-formed lines and bullets', () => {
  const r = parseCorrectionLines(`${line}\n- CORRECTION: turn=12 | WRONG: a | WANTED: b\n`)
  assert.deepEqual(r, [one, { wrong: 'a', wanted: 'b' }])
})

await t('parser ignores malformed lines', () => {
  const r = parseCorrectionLines([
    'CORRECTION: turn=1 | WRONG: only wrong',
    'CORRECTION: turn=1 | WANTED: only wanted',
    'CORRECTION: turn=x | WRONG: a | WANTED: b',
    'CORRECTION: turn=2 | WRONG:  | WANTED: b',
    'CORRECTION: turn=2 | WRONG: a | WANTED:   ',
    'just some other text',
    '',
    'CORRECTION: turn=5 | WRONG: ok | WANTED: fine',
  ].join('\n'))
  assert.deepEqual(r, [{ wrong: 'ok', wanted: 'fine' }])
  assert.deepEqual(parseCorrectionLines(''), [])
})

await t('turn is optional', () => {
  assert.deepEqual(parseCorrectionLines('CORRECTION: WRONG: a | WANTED: b'), [{ wrong: 'a', wanted: 'b' }])
})

await t('skill text rewrites CORRECTION lines so they are not parsed again', () => {
  const out = stripCorrectionsForSkill(`keep me\n- ${line}\n`)
  assert.match(out, /^keep me\n- Earlier correction, avoid: used tabs; do instead: use two spaces\n/)
  assert.deepEqual(parseCorrectionLines(out), [])
})

await t('counts are per project and per distinct session', () => {
  const f = fresh()
  recordCorrections(f, 's1', [one], 1000, '/a')
  recordCorrections(f, 's2', [one], 2000, '/b')
  recordCorrections(f, 's1', [one], 3000, '/a')
  const k = correctionKey(one.wrong, one.wanted)
  assert.equal(correctionCounts(f, '/a').get(k)?.count, 1)
  recordCorrections(f, 's3', [one], 4000, '/a')
  assert.equal(correctionCounts(f, '/a').get(k)?.count, 2)
  assert.equal(correctionCounts(f, '/a', 3500).get(k)?.count, 1)
})

await t('a project reached through a symlink counts with its real path', () => {
  const f = fresh()
  const link = join(dir, 'link')
  symlinkSync(project, link)
  recordCorrections(f, 's1', [one], 1, project)
  recordCorrections(f, 's2', [one], 2, link)
  assert.equal(correctionCounts(f, link).get(correctionKey(one.wrong, one.wanted))?.count, 2)
})

await t('an unknown session is not recorded', () => {
  assert.equal(recordCorrections(fresh(), 'unknown', [one]), 0)
})

await t('key is 12 hex and stable under case, punctuation, whitespace', () => {
  const k = correctionKey('Used tabs', 'Use two spaces')
  assert.match(k, /^[0-9a-f]{12}$/)
  assert.equal(correctionKey('  used   TABS!! ', 'use, two spaces.'), k)
  assert.notEqual(correctionKey('used tabs', 'use four spaces'), k)
})

await t('one session, or a one-off, opens no ledger item; a second session does', () => {
  const f = fresh()
  const text = `${line}\nCORRECTION: WRONG: one-off wrong | WANTED: one-off wanted`
  assert.equal(noteCorrections(text, 's1', project, f, 1000), 0)
  assert.equal(noteCorrections(text, 's1', project, f, 1500), 0)
  assert.equal(ledger('s1').length, 0)
  assert.equal(noteCorrections(line, 's2', project, f, 2000), 1)
  const rows = ledger('s2')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].source, 'inferred')
  assert.equal(rows[0].origin, 'system')
  assert.match(String(rows[0].id), /^correction:[0-9a-f]{12}$/)
  assert.match(String(rows[0].text), /used tabs/)
  assert.match(String(rows[0].text), /use two spaces/)
})

await t('another project does not count toward the repeat', () => {
  const f = fresh()
  const other = join(dir, 'other')
  mkdirSync(other)
  noteCorrections(line, 's1', other, f, 1)
  assert.equal(noteCorrections(line, 's2', project, f, 2), 0)
})

rmSync(dir, { recursive: true, force: true })
rmSync(home, { recursive: true, force: true })
console.log(`\n${pass} passed`)
