// Project backlog (#462): per-project merge of the follow-through ledgers, the state machine.
// Run with `npx tsx agent/tests/project-backlog.test.ts`.
import assert from 'node:assert'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'backlog-'))
process.env.CLAUDE_CONFIG_DIR = tmp
const { appendLoopRecord, fileableLoops, loopIds, projectLedgers, readLoopRecordsAt } = await import('../src/loops-ledger.js')
const { mergeBacklog, orderForDispatch, readProjectBacklog, setBacklogState } = await import('../src/project-backlog.js')

// Dispatch order: local before outbound, the user's own first, then oldest; stable.
{
  const b = [
    { n: 'issue', handler: 'issue', source: 'explicit', at: '2026-01-01' },
    { n: 'loop', handler: 'loop', source: 'explicit', at: '2026-01-01' },
    { n: 'inferred-old', source: 'inferred', at: '2026-01-01' },
    { n: 'explicit-new', source: 'explicit', at: '2026-02-01' },
    { n: 'explicit-old', handler: 'session', source: 'explicit', at: '2026-01-02' },
  ] as any[]
  assert.deepEqual(orderForDispatch(b).map((x) => x.n), ['explicit-old', 'explicit-new', 'inferred-old', 'loop', 'issue'])
  assert.deepEqual(orderForDispatch([]), [])
}

try {
  // A folder with no repo and no ledgers still has a (empty) backlog.
  const cwd = join(tmp, 'plain-folder')
  mkdirSync(cwd, { recursive: true })
  assert.deepEqual(readProjectBacklog(cwd), [])

  // Two sessions recorded the same ask: one row. A work row and a prompt are not items.
  const ask = 'remind me to rotate the staging key'
  for (const sid of ['s1', 's2']) {
    appendLoopRecord(sid, cwd, { kind: 'session', cwd, fg: true })
    appendLoopRecord(sid, cwd, { kind: 'ask', id: loopIds.ask(ask), text: ask, source: 'explicit', origin: 'user_mic', fg: true })
  }
  appendLoopRecord('s1', cwd, { kind: 'prompt', text: 'hello', origin: 'user_mic', fg: true })
  appendLoopRecord('s1', cwd, { kind: 'work_opened', id: loopIds.work('a1'), text: 'Run tests', fg: true })
  let items = readProjectBacklog(cwd)
  assert.equal(items.length, 1)
  assert.equal(items[0].state, 'open')
  assert.equal(items[0].ids.length, 1, 'same id in both sessions is one id')
  assert.equal(items[0].source, 'explicit')

  // Session path: open → in_progress → done, recorded in every ledger holding it; a no-op move is refused.
  const key = items[0].key
  assert.equal(setBacklogState(cwd, key, 'open'), 0)
  assert.equal(setBacklogState(cwd, key, 'in_progress', 'session'), 2)
  assert.equal(readProjectBacklog(cwd)[0].state, 'in_progress')
  assert.equal(readProjectBacklog(cwd)[0].handler, 'session')
  assert.equal(setBacklogState(cwd, key, 'done', 'session') > 0, true)
  assert.equal(readProjectBacklog(cwd)[0].state, 'done')
  assert.equal(setBacklogState(cwd, 'nope', 'done'), 0, 'unknown key')

  // Loop path: a queued item that was started is in progress, handled by the loop.
  const q = { kind: 'queued' as const, id: loopIds.queued('osborn', 'fix x'), text: 'Queued for osborn: fix x', fg: true, origin: 'tool' as const }
  appendLoopRecord('s1', cwd, q)
  assert.equal(readProjectBacklog(cwd).find((i) => i.text === q.text)!.state, 'open')
  appendLoopRecord('s1', cwd, { kind: 'started', id: q.id })
  const started = readProjectBacklog(cwd).find((i) => i.text === q.text)!
  assert.equal(started.state, 'in_progress')
  assert.equal(started.handler, 'loop')

  // Issue path: a filed url is kept on the row and the handler is the issue.
  const todo = 'follow up with Dana about the invoice'
  appendLoopRecord('s1', cwd, { kind: 'ask', id: loopIds.ask(todo), text: todo, source: 'explicit', origin: 'user_mic', fg: true })
  appendLoopRecord('s1', cwd, { kind: 'filed', id: loopIds.ask(todo), url: 'https://github.com/o/r/issues/7' })
  const filed = readProjectBacklog(cwd).find((i) => i.text === todo)!
  assert.equal(filed.issueUrl, 'https://github.com/o/r/issues/7')
  assert.equal(filed.handler, 'issue')
  assert.equal(filed.state, 'in_progress')

  // Dismissed stays visible with its state; background-slot (non-fg) rows are not backlog items.
  appendLoopRecord('s3', cwd, { kind: 'ask', id: 'ask:bg', text: 'background slot ask', fg: false })
  assert.equal(readProjectBacklog(cwd).some((i) => i.text === 'background slot ask'), false)
  assert.equal(setBacklogState(cwd, started.key, 'dismissed') > 0, true)
  items = readProjectBacklog(cwd)
  assert.equal(items.find((i) => i.key === started.key)!.state, 'dismissed')
  assert.equal(items[items.length - 1].state, 'dismissed', 'dismissed sorts last')

  // Pure merge: the most advanced unfinished state wins across ledgers.
  const rec = (kind: string, extra: any = {}) => ({ v: 1 as const, at: '2026-01-01T00:00:00.000Z', kind: kind as any, id: 'ask:z', text: 'same ask', fg: true, ...extra })
  const merged = mergeBacklog([[rec('ask')], [rec('ask'), rec('backlog_state', { status: 'in_progress', at: '2026-01-02T00:00:00.000Z' })]])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].state, 'in_progress')

  // A dismissed item is closed in the ledger too: it is never filed. A foreground sub-agent run is not an item.
  const all = projectLedgers(cwd).flatMap((l) => readLoopRecordsAt(l.path))
  assert.equal(fileableLoops(all).some((i) => i.text === q.text), false)
  appendLoopRecord('s3', cwd, { kind: 'dispatch_started', id: 'dispatch:x', text: 'sub-agent run', fg: true })
  assert.equal(readProjectBacklog(cwd).some((i) => i.text === 'sub-agent run'), false)
  console.log('project-backlog: ok')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
