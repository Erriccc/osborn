// #832: demote-on-leave. Switching away from a busy session leaves it running in a background slot,
// its result lands in the work ledger, a switch back re-attaches the same live session, and a full
// slot cap refuses the switch with a clear reason.
// Run: npx tsx agent/tests/demote-on-leave.test.ts
//
// Written from the issue contract before the implementation. Seams not yet public are marked CONTRACT:
// the seat field name on SwitchPlanContext is tolerated under several aliases (see ctxWith), and the
// re-attach flag is read as plan.reattach. Adapt those two names once the writer's code lands.
import assert from 'node:assert/strict'
import { decideNextSession, planSwitch, type SwitchPlanContext } from '../src/session-switch.js'
import { SlotRegistry, demoteCapError, type SessionSlot } from '../src/slot-manager.js'
import { foldLoops, loopIds, type LoopRecord } from '../src/loops-ledger.js'

let pass = 0
const t = (name: string, fn: () => unknown) => {
  try { fn(); pass++; console.log('ok   ', name) } catch (e: any) { console.log('FAIL ', name, '\n     ', String(e.message).split('\n')[0]); process.exitCode = 1 }
}

const OLD = 'c97588f4-0000-4000-8000-000000000000'
const NEW = '73b234e6-0000-4000-8000-000000000000'
const mk = (id: string): SessionSlot => ({ id, llm: {}, isFocused: false, workingDir: '/w' })

const busyLeave = () => decideNextSession({
  liveSessionId: OLD, queryResumeTarget: OLD, resumeTarget: NEW, hasLiveQuery: true, turnInFlight: true,
})

// CONTRACT: the seat result (SlotRegistry.admit shape) rides on the plan context under a writer-chosen name.
function ctxWith(seat: { ok: boolean; reason?: string; error?: string }, over: Record<string, unknown> = {}): SwitchPlanContext {
  const base: any = {
    permissionPending: false, meetingActive: false, targetSlot: 'none', force: false, demoteSupported: true,
    ...over,
  }
  for (const k of ['slotSeat', 'demoteSeat', 'seat', 'leaveSeat', 'bgSeat']) base[k] = seat
  base.slotFree = seat.ok
  base.seatFree = seat.ok
  return base
}

t('busy leave decision is background', () => {
  const d = busyLeave()
  assert.equal(d.action, 'switch')
  assert.equal(d.leave, 'background')
})

t('free seat: busy session is demoted (execute/demote/background), not deferred or closed', () => {
  const r = new SlotRegistry({ max: 2, foregroundId: () => OLD })
  const seat = r.demoteSeat(OLD)
  assert.equal(seat.ok, true)
  const p = planSwitch(busyLeave(), ctxWith(seat))
  assert.equal(p.kind, 'execute')
  assert.equal(p.reason, 'demote')
  assert.equal(p.leave, 'background')
})

t('full slot cap: switch is rejected with reason slot_cap and the cap text is the clear message', () => {
  const r = new SlotRegistry({ max: 2, foregroundId: () => OLD })
  r.add(mk('aaaaaaaa-1')); r.add(mk('bbbbbbbb-2'))
  const seat = r.demoteSeat(OLD)
  assert.equal(seat.ok, false)
  assert.equal(seat.reason, 'cap')
  assert.equal(seat.error, demoteCapError(2, 2))
  assert.match(seat.error!, /full \(2\/2/)
  const p = planSwitch(busyLeave(), ctxWith(seat))
  assert.equal(p.kind, 'reject')
  assert.equal(p.reason, 'slot_cap')
  assert.equal(r.size, 2, 'nothing evicted to make room')
})

t('cap of 0 slots refuses every demote', () => {
  const r = new SlotRegistry({ max: 0, foregroundId: () => OLD })
  const p = planSwitch(busyLeave(), ctxWith(r.demoteSeat(OLD)))
  assert.equal(p.kind, 'reject')
  assert.equal(p.reason, 'slot_cap')
})

t('full cap + force: still executes as forced and closes the old session', () => {
  const r = new SlotRegistry({ max: 1, foregroundId: () => OLD })
  r.add(mk('aaaaaaaa-1'))
  const p = planSwitch(busyLeave(), ctxWith(r.demoteSeat(OLD), { force: true }))
  assert.equal(p.kind, 'execute')
  assert.equal(p.reason, 'forced')
  assert.equal(p.leave, 'close')
})

t('an idle leaving session is never demoted and never needs a seat', () => {
  const idle = decideNextSession({ liveSessionId: OLD, queryResumeTarget: OLD, resumeTarget: NEW, hasLiveQuery: true, turnInFlight: false })
  const p = planSwitch(idle, ctxWith({ ok: false, reason: 'cap' }))
  assert.equal(p.kind, 'execute')
  assert.equal(p.reason, 'idle')
  assert.equal(p.leave, 'close')
})

t('meeting and busy-target rejections still outrank demote', () => {
  const seat = { ok: true }
  assert.equal(planSwitch(busyLeave(), ctxWith(seat, { meetingActive: true })).reason, 'meeting_active')
  assert.equal(planSwitch(busyLeave(), ctxWith(seat, { targetSlot: 'busy' })).reason, 'target_busy_in_background')
})

t('demoteSupported false keeps finish-then-switch (defer / needs_you)', () => {
  assert.equal(planSwitch(busyLeave(), ctxWith({ ok: true }, { demoteSupported: false })).kind, 'defer')
  const p = planSwitch(busyLeave(), ctxWith({ ok: true }, { demoteSupported: false, permissionPending: true }))
  assert.equal(p.reason, 'needs_you')
})

t('re-attach: switching back to a demoted slot re-attaches the live session, no kill and no cold start', () => {
  // The demoted session now sits in the registry; the user switches back to it.
  const r = new SlotRegistry({ max: 2, foregroundId: () => NEW })
  r.add(mk(OLD))
  assert.equal(r.has(OLD), true)
  const back = decideNextSession({ liveSessionId: NEW, queryResumeTarget: NEW, resumeTarget: OLD, hasLiveQuery: true, turnInFlight: false })
  assert.equal(back.action, 'switch')
  assert.equal(back.runIn, OLD)
  // CONTRACT: a 'demoted' slot (live process the hub parked) plans a re-attach, not stopSlotFirst.
  const p: any = planSwitch(back, { permissionPending: false, meetingActive: false, targetSlot: 'demoted', force: false, demoteSupported: true } as any)
  assert.equal(p.kind, 'execute')
  assert.equal(p.reattach, true, 'plan.reattach marks adopting the live slot')
  assert.equal(p.stopSlotFirst, false, 'the live process is kept, not stopped')
  assert.notEqual(p.reason, 'no_live_query', 'not a cold start')
})

t('re-attach regression: a plain idle background slot still stops first (old behaviour)', () => {
  const back = decideNextSession({ liveSessionId: NEW, queryResumeTarget: NEW, resumeTarget: OLD, hasLiveQuery: true, turnInFlight: false })
  const p = planSwitch(back, { permissionPending: false, meetingActive: false, targetSlot: 'idle', force: false, demoteSupported: true } as any)
  assert.equal(p.kind, 'execute')
  assert.equal(p.stopSlotFirst, true)
})

t('work ledger: demoted session result is recorded and folds to result_ready on the left session id', () => {
  const id = loopIds.work(`demote:${OLD}`)
  const recs: LoopRecord[] = [
    { v: 1, at: '2026-12-03T10:00:00.000Z', kind: 'work_opened', id, text: 'demoted session: refactor', owner: 'main', via: 'dispatch' },
    { v: 1, at: '2026-12-03T10:05:00.000Z', kind: 'work_result', id, result: 'refactor finished, tests pass' },
  ]
  const item = foldLoops(recs).get(id)!
  assert.ok(item, 'row exists')
  assert.equal(item.result, 'refactor finished, tests pass')
  assert.equal(item.resultAt, '2026-12-03T10:05:00.000Z')
  assert.equal((item as any).workState ?? (item as any).state, 'result_ready')
})

t('work ledger: a demoted row with no result yet stays opened, never delivered', () => {
  const id = loopIds.work(`demote:${OLD}`)
  const item = foldLoops([{ v: 1, at: '2026-12-03T10:00:00.000Z', kind: 'work_opened', id, text: 'x', owner: 'main' }]).get(id)!
  assert.ok(item)
  assert.notEqual((item as any).workState ?? (item as any).state, 'delivered')
  assert.equal(item.result, undefined)
})

console.log(`\n${pass} passed`)
