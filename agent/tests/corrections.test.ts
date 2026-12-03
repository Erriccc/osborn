// Corrections: parse CORRECTION lines, count repeats across sessions, open a ledger item once repeated.
// Run: npx tsx agent/tests/corrections.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'corrections-home-'))
process.env.CLAUDE_CONFIG_DIR = join(home, '.claude')
process.env.OSBORN_HOME = join(home, '.osborn')

const { parseCorrectionLines, stripCorrectionsForSkill, correctionKey, noteCorrections } =
  await import('../src/corrections.js')
const { appendLoopRecord, readLoopRecords, fileableLoops } = await import('../src/loops-ledger.js')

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

await t('key is 12 hex and stable under case, punctuation, whitespace', () => {
  const k = correctionKey('Used tabs', 'Use two spaces')
  assert.match(k, /^[0-9a-f]{12}$/)
  assert.equal(correctionKey('  used   TABS!! ', 'use, two spaces.'), k)
  assert.notEqual(correctionKey('used tabs', 'use four spaces'), k)
})

await t('one session, or a one-off, opens no item; a second session does', () => {
  const f = fresh()
  const text = `${line}\nCORRECTION: WRONG: one-off wrong | WANTED: one-off wanted`
  assert.equal(noteCorrections(text, 's1', project, f, 1000).length, 0)
  assert.equal(noteCorrections(text, 's1', project, f, 1500).length, 0)
  const recs = noteCorrections(line, 's2', project, f, 2000)
  assert.equal(recs.length, 1)
  assert.equal(recs[0].kind, 'correction')
  assert.equal(recs[0].source, 'inferred')
  assert.equal(recs[0].origin, 'system')
  assert.match(String(recs[0].id), /^correction:[0-9a-f]{12}$/)
  assert.match(String(recs[0].text), /used tabs/)
  assert.match(String(recs[0].text), /use two spaces/)
  assert.ok(String(recs[0].text).length <= 200)
})

await t('the same session repeating a correction does not count twice', () => {
  const f = fresh()
  noteCorrections(line, 's1', project, f, 1)
  assert.equal(noteCorrections(line, 's1', project, f, 2).length, 0)
})

await t('a project reached through a symlink counts with its real path', () => {
  const f = fresh()
  const link = join(dir, 'link')
  symlinkSync(project, link)
  noteCorrections(line, 's1', project, f, 1)
  assert.equal(noteCorrections(line, 's2', link, f, 2).length, 1)
})

await t('an unknown session is not recorded', () => {
  const f = fresh()
  noteCorrections(line, 'unknown', project, f, 1)
  assert.equal(noteCorrections(line, 's1', project, f, 2).length, 0)
})

await t('another project does not count toward the repeat', () => {
  const f = fresh()
  const other = join(dir, 'other')
  mkdirSync(other)
  noteCorrections(line, 's1', other, f, 1)
  assert.equal(noteCorrections(line, 's2', project, f, 2).length, 0)
})

await t('secrets in a correction are redacted before it is stored', () => {
  const r = parseCorrectionLines('CORRECTION: WRONG: used key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 | WANTED: use env')
  assert.equal(r.length, 1)
  assert.ok(!r[0].wrong.includes('abcdefghijklmnopqrstuvwxyz0123456789'))
})

await t('a recorded item with the foreground flag is fileable', () => {
  const f = fresh()
  noteCorrections(line, 's1', project, f, 1)
  const [rec] = noteCorrections(line, 's2', project, f, 2)
  appendLoopRecord('s2', project, { kind: 'session', cwd: project, fg: true })
  appendLoopRecord('s2', project, { ...rec, fg: true })
  const items = fileableLoops(readLoopRecords('s2', project))
  assert.equal(items.filter((i) => i.kind === 'correction').length, 1)
})

await t('a dismissed correction is not proposed again, in any session', () => {
  const f = fresh()
  noteCorrections(line, 's1', project, f, 1)
  const [rec] = noteCorrections(line, 's2', project, f, 2)
  appendLoopRecord('s2', project, { kind: 'session', cwd: project, fg: true })
  appendLoopRecord('s2', project, { ...rec, fg: true })
  appendLoopRecord('s2', project, { kind: 'backlog_state', id: rec.id, status: 'dismissed' } as any)
  assert.deepEqual(noteCorrections(line, 's3', project, f, 3), [])
})

await t('a dismissed correction stays closed when rewritten in its own session', () => {
  const f = fresh()
  const project = join(dir, 'proj2')
  mkdirSync(project)
  noteCorrections(line, 's1', project, f, 1)
  const [rec] = noteCorrections(line, 's2', project, f, 2)
  appendLoopRecord('s9', project, { kind: 'session', cwd: project, fg: true })
  appendLoopRecord('s9', project, { ...rec, fg: true })
  appendLoopRecord('s9', project, { kind: 'backlog_state', id: rec.id, status: 'dismissed' } as any)
  appendLoopRecord('s9', project, { ...rec, fg: true })
  assert.equal(fileableLoops(readLoopRecords('s9', project)).filter((i) => i.kind === 'correction').length, 0)
})

rmSync(dir, { recursive: true, force: true })
rmSync(home, { recursive: true, force: true })
console.log(`\n${pass} passed`)
