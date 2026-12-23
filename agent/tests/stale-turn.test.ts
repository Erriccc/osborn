import assert from 'node:assert/strict'
import { isSpeakable, wasCut, foldsIntoCut, staleIdOnConsume, isStaleBlock, currentIdOnPush, ReplayScheduler, takePending, putBack, settleAfterSay, isExpired, expireDecision, appendBlock, partitionForReplay, liveBlocks, joinBlocks, expiredChars, heardSlice, playedSeconds, SUPPRESSED_MAX_AGE_MS as MAX, HEARD_MAX_AGE_MS as HEARD, isHeardExpired } from '../src/stale-turn.js'
import { noiseGate } from '../src/noise-gate.js'

let stale: string | null = null
// barge-in recorded but never consumed: later blocks of that turn still play
const ctx = { spokenText: 'hello', messageId: 'A' }
assert.equal(isStaleBlock(stale, 'A'), false, 'unconsumed barge-in does not drop the turn')
// consumed: rest of the old turn dropped, the next turn (new id) passes
stale = staleIdOnConsume(ctx, stale)
assert.equal(isStaleBlock(stale, 'A'), true)
assert.equal(isStaleBlock(stale, 'B'), false)
// blocks without an id always pass
assert.equal(isStaleBlock(stale, undefined), false)
assert.equal(isStaleBlock(stale, null), false)
// suppressed-text-only or id-less contexts do not mark
assert.equal(staleIdOnConsume({ spokenText: '' , messageId: 'C' }, 'A'), 'A')
assert.equal(staleIdOnConsume({ spokenText: 'x' }, 'A'), 'A')
assert.equal(staleIdOnConsume(null, 'A'), 'A')
// next barge-in replaces the old id
assert.equal(staleIdOnConsume({ spokenText: 'y', messageId: 'B' }, 'A'), 'B')

// #539 D: successful interrupt, no result -> retired id; next push gets a fresh id
{
  const retired = new Set<string>(['OLD'])
  const isRetired = (id: string) => retired.has(id)
  assert.equal(isStaleBlock(null, 'OLD', isRetired), true, 'leftover old-id block is stale')
  assert.equal(currentIdOnPush(retired, 'OLD'), null, 'next push drops the retired id')
  assert.equal(isStaleBlock(null, 'NEW', isRetired), false, 'new reply is not stale')
  assert.equal(isStaleBlock(null, undefined, isRetired), false)
  assert.equal(isStaleBlock('NEW', 'NEW', isRetired), true, 'the consumed-stale id still counts')
  assert.equal(currentIdOnPush(new Set(), 'LIVE'), 'LIVE')
}

assert.equal(isExpired(0, MAX), false); assert.equal(isExpired(0, MAX + 1), true); assert.equal(MAX, 300_000, 'a held reply stays speakable for about 5 min (#664)')

// #539 A: the scheduler with fake timers and state (flap, triage, expiry)
{
  const realST = globalThis.setTimeout, realCT = globalThis.clearTimeout
  let now = 0, seq = 0
  const mk = (t: string, at: number): any => ({ suppressedBlocks: t ? [{ text: t, at }] : [], timestamp: at })
  const timers = new Map<number, { at: number; f: () => void }>()
  ;(globalThis as any).setTimeout = (f: () => void, ms: number) => { timers.set(++seq, { at: now + ms, f }); return seq }
  ;(globalThis as any).clearTimeout = (id: number) => { timers.delete(id) }
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      timers.delete(next[0]); now = next[1].at; next[1].f()
    }
    now = end
  }
  try {
    const st = { li: mk('reply A', 0) as any, listening: true, triaging: false, speaking: false, session: true }
    const log: string[] = []
    const sch = new ReplayScheduler({
      current: () => st.li, userListening: () => st.listening,
      inputs: (c) => ({ hasSession: st.session, sameInterruption: st.li === c, hasText: !!st.li?.suppressedBlocks.length, agentSpeaking: st.speaking, gateTriaging: st.triaging }),
      speak: () => { log.push('speak'); st.li = takePending(st.li).rest }, expire: () => { log.push('expire'); st.li = null },
      log: (m) => log.push(m), now: () => now,
    })
    // flap: back to speaking cancels, the next listening restarts the full 1.2s window
    sch.arm(); advance(1000); st.listening = false; sch.cancel(); advance(5000)
    assert.deepEqual(log, [], 'a flap to speaking cancels the replay')
    st.listening = true; sch.arm(); advance(1100); assert.deepEqual(log, []); advance(200)
    assert.deepEqual(log, ['speak'])
    assert.equal(st.li.suppressedBlocks.length, 0, 'spoken text is cleared (B/A never replay twice)')
    // gate triaging: skipped, re-armed, then speaks after the gate dropped the utterance
    log.length = 0; st.li = mk('reply B', now); st.triaging = true
    sch.arm(); advance(1300); assert.match(log[0], /WAITING 7 chars \(user talking, speech hold or noise gate/)
    st.triaging = false; advance(1300); assert.equal(log.at(-1), 'speak')
    // agent speaking, then done: re-arm continues until quiet
    log.length = 0; st.li = mk('reply C', now); st.speaking = true
    sch.arm(); advance(2500); assert.equal(log.length, 2); st.speaking = false; advance(1300); assert.equal(log.at(-1), 'speak')
    // expiry: text older than the max age is cleared, never spoken
    log.length = 0; st.li = mk('old', now - MAX - 1_000); st.speaking = false
    sch.arm(); advance(1300); assert.ok(log.includes('expire') && !log.includes('speak'), JSON.stringify(log)); assert.equal(st.li, null)
    // consumed by a new turn: identity changed -> skipped, nothing spoken
    log.length = 0; st.speaking = false; st.li = mk('x', now); sch.arm(); st.li = null; advance(1300)
    assert.match(log[0], /SKIPPED 1 chars \(replaced or consumed/)
    // the agent never stops speaking: bounded re-arms, then it gives up without speaking
    log.length = 0; st.li = mk('reply D', now); st.speaking = true
    sch.arm(); advance(30_000); st.speaking = false
    assert.equal(log.filter((m) => m.startsWith('REPLAY WAITING')).length, 5, JSON.stringify(log))
    assert.match(log.at(-1)!, /SKIPPED 7 chars \(agent speaking, gave up\)/); assert.ok(!log.includes('speak'))
    // the user spoke again before the timer fired (no cancel reached it), no session, or the text was taken
    for (const [set, why] of [
      [() => { st.listening = false }, /user speaking/],
      [() => { st.session = false }, /no session/],
      [() => { st.li.suppressedBlocks = [] }, /nothing buffered/],
    ] as const) {
      log.length = 0; st.listening = true; st.session = true; st.li = mk('reply E', now)
      sch.arm(); set(); advance(1300)
      assert.equal(log.length, 1, JSON.stringify(log)); assert.match(log[0], why)
    }
  } finally { globalThis.setTimeout = realST; globalThis.clearTimeout = realCT }
}

// #539 A: the replay's gateTriaging input is true only while classify() holds an utterance
{
  const key = process.env.OPENROUTER_API_KEY
  delete process.env.OPENROUTER_API_KEY
  try {
    const ctx = { recentTurns: [], activeWork: '' }
    assert.equal(noiseGate.triaging, false)
    const held = [noiseGate.classify('x', ctx), noiseGate.classify('y', ctx)]
    assert.equal(noiseGate.triaging, true, 'held while triage runs')
    await Promise.all(held)
    assert.equal(noiseGate.triaging, false, 'released once every triage settled')
  } finally { if (key !== undefined) process.env.OPENROUTER_API_KEY = key }
}

// #539 B: older pending blocks are taken (and cleared) before a newer block speaks
{
  const li = { suppressedBlocks: [{ text: 'A', at: 3 }], timestamp: 3, spokenText: 'x', recentMessages: '' }
  const { blocks, rest } = takePending(li)
  assert.equal(joinBlocks(blocks), 'A'); assert.equal(rest!.suppressedBlocks.length, 0); assert.equal(rest!.spokenText, 'x')
  assert.equal(takePending(null).blocks.length, 0); assert.equal(takePending(rest).blocks.length, 0, 'never spoken twice')
}

// #539 C: blocks buffered after a say started survive its uninterrupted finish
{
  assert.equal(settleAfterSay(null), null)
  assert.equal(settleAfterSay({ spokenText: 'x', recentMessages: 'y', suppressedBlocks: [], timestamp: 1 }), null)
  assert.deepEqual(
    settleAfterSay({ spokenText: 'x', recentMessages: 'y', suppressedBlocks: [{ text: 'later', turnId: 'T', at: 5 }], timestamp: 9 }),
    { spokenText: '', recentMessages: '', suppressedBlocks: [{ text: 'later', turnId: 'T', at: 5 }], timestamp: 5 },
    'the kept block keeps its turn id and first-buffered time',
  )
}
// #539 B put-back: a replay cut off before it was heard returns to the buffer (the user's own turn committed)
{
  const base = { spokenText: '', recentMessages: '' }
  const B2 = { text: 'B2', turnId: 'T1', at: 100 }
  let li: any = { ...base, suppressedBlocks: [B2], timestamp: 100 }
  const { blocks, rest } = takePending(li); li = rest
  assert.equal(li.suppressedBlocks.length, 0)
  li = { ...li, suppressedBlocks: [{ text: 'B3', turnId: 'T1', at: 500 }], timestamp: 500 }
  li = putBack(li, blocks, 1000)
  assert.equal(joinBlocks(li.suppressedBlocks), 'B2\nB3', 'older text first, newer kept')
  assert.equal(li.suppressedBlocks[0].at, 100, 'keeps the original age per block')
  assert.equal(li.timestamp, 500, 'context time untouched')
  const after = putBack({ ...base, spokenText: 'heard', suppressedBlocks: [], timestamp: 900 } as any, [B2], 1000) as any
  assert.equal(joinBlocks(after.suppressedBlocks), 'B2'); assert.equal(after.spokenText, 'heard'); assert.equal(after.suppressedBlocks[0].turnId, 'T1')
  assert.equal(after.timestamp, 900, 'an older put-back block never ages the heard context')
  assert.equal(joinBlocks((putBack(null, [B2], 1000) as any).suppressedBlocks), 'B2')
  assert.equal(putBack(null, [{ text: 'B2', at: 0 }], MAX + 1_000), null, 'expired text is not put back')
}

// #549: per-block provenance and age
{
  const stale = (ids: string[]) => (id?: string) => !!id && ids.includes(id)
  const texts = (bs: any[]) => bs.map((b) => b.text)
  // retired + live, either order: retired never spoken (kept for the prompt), live spoken
  for (const order of [['R', 'L'], ['L', 'R']]) {
    let li: any = null
    order.forEach((id, n) => { li = appendBlock(li, id === 'R' ? 'retired' : 'live', id, 1000 + n) })
    const p = partitionForReplay(li.suppressedBlocks, 2000, stale(['R']))
    assert.deepEqual(texts(p.speak), ['live'], order.join()); assert.deepEqual(texts(p.keep), ['retired'])
  }
  // a no-id block after a retired one does not erase the retired entry's provenance, and is itself live
  let li: any = appendBlock(null, 'retired', 'R', 0)
  li = appendBlock(li, 'anon', undefined, 1)
  assert.deepEqual(li.suppressedBlocks.map((b: any) => b.turnId), ['R', undefined])
  const p = partitionForReplay(li.suppressedBlocks, 2, stale(['R']))
  assert.deepEqual([texts(p.speak), texts(p.keep)], [['anon'], ['retired']])
  // appends at t=0 and t=50s: the t=0 block expires at the max age whatever was appended later
  let e: any = appendBlock(null, 'first', 'T', 0)
  e = appendBlock(e, 'second', 'T', 50_000)
  assert.deepEqual(texts(liveBlocks(e.suppressedBlocks, MAX)), ['first', 'second'])
  assert.deepEqual(texts(liveBlocks(e.suppressedBlocks, MAX + 1)), ['second'])
  const q = partitionForReplay(e.suppressedBlocks, MAX + 1, () => false)
  assert.deepEqual([texts(q.speak), q.expired], [['second'], 1])
  // carried into a new context (handleSpeechDone) keeps original times: same objects
  assert.equal(liveBlocks(e.suppressedBlocks, 1)[0].at, 0)
  // a say started, then a block arrives: settleAfterSay keeps it with its own time
  const kept = settleAfterSay({ ...appendBlock(null, 'post', 'T9', 7_000), spokenText: 'x' } as any)
  assert.deepEqual(kept!.suppressedBlocks, [{ text: 'post', turnId: 'T9', at: 7_000 }])
}

// #549: the replay timer's expire keeps a fresh heard context, dropping only its expired blocks
{
  const heard = (timestamp: number, at: number) => ({ spokenText: 'heard', recentMessages: 'r', timestamp, suppressedBlocks: [{ text: 'old', at }] })
  assert.equal(expireDecision(heard(MAX - 500, 0), MAX + 100), 'drop-blocks', 'a barge-in 0.6s old survives its expired block')
  assert.equal(expireDecision(heard(0, 0), MAX + 100), 'clear', 'the heard context itself is over the max age')
  assert.equal(expireDecision(appendBlock(null, 'only', 'T', 0), MAX + 100), 'clear', 'buffer-only, every block expired')
  assert.equal(expireDecision({ ...heard(MAX - 500, 0), spokenText: '' }, MAX + 100), 'clear', 'nothing heard: nothing to keep')
  assert.equal(expireDecision(null, MAX + 100), 'keep', 'no context: no-op')
  assert.equal(expireDecision(heard(MAX - 500, 30_000), MAX + 100), 'keep', 'a live block: nothing expired')
}
// #664: the heard context keeps its own 60s limit while blocks live 5 min
assert.equal(HEARD, 60_000); assert.equal(isHeardExpired(0, HEARD + 1), true); assert.equal(isExpired(0, HEARD + 1), false)

// B3: heardSlice
assert.equal(heardSlice('hello world again', 8), 'hello', 'cut at the last space')
assert.equal(heardSlice('extraordinarily long', 5), 'extra', 'first word longer than charCount: the chars, not the whole block')
assert.equal(heardSlice('hi there', 0), 'hi', 'a zero position still gives the first word, never the whole block')
assert.equal(heardSlice('hi there and more', 0.03 * 14), 'hi', 'a 0.03 s position is not the whole reply')
assert.equal(heardSlice('single', 0), 'single', 'one word: nothing shorter to claim')
assert.equal(heardSlice('short', 99), 'short', 'clamped to the text')
assert.equal(heardSlice('a b', 1), 'a')
assert.equal(heardSlice('Sure.\n\nHere we go', 0), 'Sure.', 'first word splits on any whitespace (#675)')
assert.equal(heardSlice('one\ntwo three', 9), 'one\ntwo', 'cut at the last whitespace, newline included')
// A residual: expired blocks are counted in chars, by the same clock as the partition
{
  const bs = [{ text: 'abcd', at: 0 }, { text: 'xy', at: 50_000 }]
  assert.equal(expiredChars(bs, MAX + 100), 4)
  assert.equal(expiredChars(bs, 1000), 0)
  assert.equal(partitionForReplay(bs, MAX + 100, () => false).expired, 1)
}

// #675: a cut before the first audio frame heard nothing, and still counts as an interruption
{
  const { getInterruptedNote } = await import('../src/prompts.js')
  const nothing = { spokenText: '', heardNothing: true, messageId: 'T1' }
  assert.equal(wasCut(nothing), true, 'heard nothing is still a cut')
  assert.equal(wasCut({ spokenText: '' }), false, 'buffer-only context is not a cut')
  assert.equal(staleIdOnConsume(nothing, null), 'T1', 'the cut turn goes stale')
  assert.equal(expireDecision({ ...nothing, recentMessages: '', suppressedBlocks: [], timestamp: MAX - 500 }, MAX + 100), 'drop-blocks', 'a recent nothing-heard cut survives its expired blocks')
  const note = getInterruptedNote({ ...nothing, fullBlockText: 'Second part.', recentMessages: 'First part. Second part.', userText: 'wait', liveSubagents: [] })
  assert.match(note, /heard before cutoff: nothing of the part being spoken/)
  assert.match(note, /everything after it are unheard:\n"Second part\."/, 'the unplayed part is quoted so earlier, played chunks are not taken as unheard')
  assert.doesNotMatch(note, /estimate from playback timing/)
  assert.doesNotMatch(note, /quoted heard text/, 'the unheard part is not called heard')
  assert.equal(getInterruptedNote({ ...nothing, fullBlockText: 'Zed.', recentMessages: '', userText: 'wait', liveSubagents: [] }).split('Zed.').length - 1, 1, 'the unplayed block is quoted once')
  assert.match(getInterruptedNote({ spokenText: 'Hello', recentMessages: 'Hello there', userText: 'wait', liveSubagents: [] }), /heard before cutoff:\n"Hello"/)
}

// #675: an unplayed chunk behind a fresh cut folds into it; a buffer-only or old context does not
{
  const cut = { spokenText: 'Hi', timestamp: 10_000 }
  assert.equal(foldsIntoCut(cut, 10_500), true, 'fresh cut with heard text')
  assert.equal(foldsIntoCut({ spokenText: '', heardNothing: true, timestamp: 10_000 }, 11_999), true, 'fresh nothing-heard cut')
  assert.equal(foldsIntoCut(cut, 12_000), false, 'window over')
  assert.equal(foldsIntoCut({ spokenText: '', timestamp: 10_000 }, 10_100), false, 'buffer-only is not a cut')
  assert.equal(foldsIntoCut(null, 0), false)
}

// #711 stage 3: the SDK's position never counts for more than this chunk's own wall clock
{
  assert.equal(playedSeconds(3, null, 5000), null, 'no first frame: nothing played')
  assert.equal(playedSeconds(3, 4700, 5000), 0.3, 'stale earlier-chunk position capped by this chunk')
  assert.equal(playedSeconds(0.2, 4000, 5000), 0.2, 'a smaller SDK position is kept')
  assert.equal(playedSeconds(0, 4000, 5000), 1, 'no SDK position: wall clock')
}
// isSpeakable — the gate that stops the voice model being handed non-words.
// Everything in the first list used to pass, because `.trim()` was the only
// check, and the model then tried to pronounce it out loud.
{
  for (const quiet of [
    '', '   ', '\n',
    '...', '\u2026', '.', '!!!', '**', '---', '\u2014', '~~', '-', '\u00b7',
    '(quiet)', '[silence]', '(no response)', '(stays quiet)',
  ]) assert.equal(isSpeakable(quiet), false, `should stay silent for ${JSON.stringify(quiet)}`)

  for (const speech of [
    'Hello.', 'Done.', 'Sorry, I encountered an error.',
    'OK', 'hm', 'Yes.', '42', 'CI is green',
    'shhh',                       // two distinct letters: a real word, spoken
    'The file is at /tmp/a.txt.',
    // One character is a real answer to "how many?" — muting it would be
    // worse than any stray noise. A doubled character is a word, not a run.
    '5', 'a', 'I', '\u4f60', '\u0663', 'oo', '\u3042\u3042',
    // Repeated characters are left speakable on purpose: a rule muting them
    // caught these real answers, and its only gain was unverified noise.
    '000', '111', 'www', 'aaa', 'hmm', 'mmm',
  ]) assert.equal(isSpeakable(speech), true, `should speak ${JSON.stringify(speech)}`)

  assert.equal(isSpeakable(null), false, 'null is silence')
  assert.equal(isSpeakable(undefined), false, 'undefined is silence')
}

console.log('stale-turn: ok')
