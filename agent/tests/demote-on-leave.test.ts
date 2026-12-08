// #832: demote-on-leave. Switching away from a busy session leaves it running in a background slot,
// a switch back re-attaches the same live session, and a full slot cap defers the switch (Switch now still closes).
// Run: npx tsx agent/tests/demote-on-leave.test.ts
import assert from 'node:assert/strict'
import { canDemote, decideNextSession, planSwitch, type SwitchPlanContext } from '../src/session-switch.js'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { SlotRegistry, moveListeners, type SessionSlot } from '../src/slot-manager.js'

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

function ctxWith(seat: { ok: boolean }, over: Partial<SwitchPlanContext> = {}): SwitchPlanContext {
  return { permissionPending: false, meetingActive: false, targetSlot: 'none', force: false, demoteSupported: true, demoteSeat: seat, ...over }
}

t('busy leave decision is background', () => {
  const d = busyLeave()
  assert.equal(d.action, 'switch')
  assert.equal(d.leave, 'background')
})

t('free seat: busy session is demoted (execute/demote/background), not deferred or closed', () => {
  const r = new SlotRegistry({ max: 2, foregroundId: () => OLD })
  const seat = r.admit(OLD, { leaving: true })
  assert.equal(seat.ok, true)
  const p = planSwitch(busyLeave(), ctxWith(seat))
  assert.equal(p.kind, 'execute')
  assert.equal(p.reason, 'demote')
  assert.equal(p.leave, 'background')
})

t('full slot cap: the busy switch is deferred (Switch now stays offered), nothing evicted', () => {
  const r = new SlotRegistry({ max: 2, foregroundId: () => OLD })
  r.add(mk('aaaaaaaa-1')); r.add(mk('bbbbbbbb-2'))
  const seat = r.admit(OLD, { leaving: true })
  assert.equal(seat.ok, false)
  assert.equal(seat.reason, 'cap')
  assert.match(seat.error!, /\(2\/2/)
  const p = planSwitch(busyLeave(), ctxWith(seat))
  assert.equal(p.kind, 'defer')
  assert.equal(p.reason, 'busy')
  assert.equal(r.size, 2, 'nothing evicted to make room')
})

t('cap of 0 slots never demotes', () => {
  const r = new SlotRegistry({ max: 0, foregroundId: () => OLD })
  const p = planSwitch(busyLeave(), ctxWith(r.admit(OLD, { leaving: true })))
  assert.equal(p.kind, 'defer')
})

t('full cap + force: still executes as forced and closes the old session', () => {
  const r = new SlotRegistry({ max: 1, foregroundId: () => OLD })
  r.add(mk('aaaaaaaa-1'))
  const p = planSwitch(busyLeave(), ctxWith(r.admit(OLD, { leaving: true }), { force: true }))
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

t('a pending approval is answered first; forced, it moves with the session', () => {
  assert.equal(planSwitch(busyLeave(), ctxWith({ ok: true }, { permissionPending: true })).reason, 'needs_you')
  assert.equal(planSwitch(busyLeave(), ctxWith({ ok: true }, { permissionPending: true, force: true })).reason, 'demote')
})

t('admit(leaving): the foreground rule is skipped, a slot already holding it and the cap still apply, freeing counts back', () => {
  const r = new SlotRegistry({ max: 1, foregroundId: () => OLD })
  assert.equal(r.admit(OLD).ok, false)
  assert.equal(r.admit(OLD, { leaving: true }).ok, true)
  r.add(mk(NEW))
  assert.equal(r.admit(OLD, { leaving: true }).ok, false)
  assert.equal(r.admit(OLD, { leaving: true, freeing: NEW }).ok, true, 'the slot moving back frees its seat')
  r.add(mk(OLD))
  assert.equal((r.admit(OLD, { leaving: true }) as any).reason, 'duplicate')
})

t('detach drops a slot without aborting it and marks it reattached; `only` guards a newer slot', () => {
  const r = new SlotRegistry({ max: 2, foregroundId: () => NEW })
  let aborted = 0
  const slot = mk(OLD); (slot.llm as any) = { abortQuery() { aborted++ }, closeSession() { aborted++ } }
  r.add(slot)
  assert.equal(r.detach(OLD, mk(OLD)), undefined, 'not the registered object')
  assert.equal(r.detach(OLD, slot), slot)
  assert.equal(slot.reattached, true)
  assert.equal(r.has(OLD), false)
  assert.equal(aborted, 0)
})

t('moveListeners moves on and once listeners, keeps once as once, leaves other events alone', () => {
  const a = new EventEmitter(), b = new EventEmitter()
  const got: string[] = []
  a.on('x', (v) => got.push('on:' + v)); a.once('x', (v) => got.push('once:' + v)); a.on('keep', () => got.push('keep'))
  moveListeners(a, b, ['x'])
  assert.equal(a.listenerCount('x'), 0)
  b.emit('x', 1); b.emit('x', 2)
  assert.deepEqual(got, ['on:1', 'once:1', 'on:2'])
  a.emit('keep')
  assert.equal(got.at(-1), 'keep')
})

t('canDemote is off by default and on only with OSBORN_DEMOTE_ON_LEAVE=on/1/true', () => {
  const base = { swappable: true, leftSessionId: OLD }
  assert.equal(canDemote({ ...base, env: {} }), false)
  for (const v of ['off', '0', 'false', 'no', '']) assert.equal(canDemote({ ...base, env: { OSBORN_DEMOTE_ON_LEAVE: v } }), false, v)
  for (const v of ['on', '1', 'true', 'ON']) assert.equal(canDemote({ ...base, env: { OSBORN_DEMOTE_ON_LEAVE: v } }), true, v)
})

t('canDemote needs a swappable brain and a session id even when on', () => {
  const env = { OSBORN_DEMOTE_ON_LEAVE: 'on' }
  assert.equal(canDemote({ env, swappable: false, leftSessionId: OLD }), false)
  assert.equal(canDemote({ env, swappable: true, leftSessionId: null }), false)
})

console.log(`\n${pass} passed`)

t('the executor guards a demoted session: hub tools never auto-approved, join stops it, seat re-checked', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
  assert.ok(/mcp__\(dispatch\|founder\|mail\)__/.test(src) && /isAlwaysAllowed\(sessionAllows, d\.toolName/.test(src))
  assert.ok(/Join resumes demoted session/.test(src))
  assert.ok(/demoteSeatHeld\(target, plan, warmParkKey\(llmAny\)\)/.test(src))
})
