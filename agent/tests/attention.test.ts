// Run: npx tsx agent/tests/attention.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'osb-attention-'))
process.env.HOME = home
process.env.CLAUDE_CONFIG_DIR = join(home, '.claude')
delete process.env.OSBORN_SPEECH_TIMELINE_HOLD

const { AttentionState, parseAttention, ATTENTION_TTL_MS } = await import('../src/attention.js')

// parse: bad input refused
assert.equal(parseAttention(null), null)
assert.equal(parseAttention({ kind: 'audio', state: 'playing' }), null)
assert.equal(parseAttention({ kind: 'deck', state: 'playing' }), null)
assert.equal(parseAttention({ kind: 'video', state: 'rewinding' }), null)
assert.deepEqual(parseAttention({ kind: 'video', state: 'playing', summary: 'x' }), { kind: 'video', state: 'playing' })

// no signal: nothing held
assert.equal(new AttentionState().holding(1000), false)

// a video plays: hold; it stops: released (set returns true so the replay arms)
{
  const a = new AttentionState()
  assert.equal(a.set({ kind: 'video', state: 'playing' }, 1000), false)
  assert.equal(a.holding(2000), true)
  assert.equal(a.set({ kind: 'video', state: 'paused' }, 3000), true, 'playing -> paused releases held speech')
  assert.equal(a.holding(3100), false)
  assert.equal(a.set({ kind: 'video', state: 'closed' }, 4000), false, 'already released')
}

// closed tab: the report goes stale, never mutes for good
{
  const a = new AttentionState()
  a.set({ kind: 'video', state: 'playing' }, 0)
  assert.equal(a.holding(ATTENTION_TTL_MS - 1), true)
  assert.equal(a.holding(ATTENTION_TTL_MS + 1), false)
}

// the hold's length is taken once, from its first playing report (heartbeats do not restart it); reset clears it
{
  const a = new AttentionState()
  a.set({ kind: 'video', state: 'playing' }, 1000)
  a.set({ kind: 'video', state: 'playing' }, 16_000)
  a.set({ kind: 'video', state: 'paused' }, 20_000)
  assert.equal(a.takeHeldMs(20_000), 19_000)
  assert.equal(a.takeHeldMs(30_000), 0, 'taken once')
  a.set({ kind: 'video', state: 'playing' }, 40_000)
  a.reset()
  assert.equal(a.takeHeldMs(50_000), 0, 'reset clears the hold')
  assert.equal(a.holding(50_000), false)
}

// the kill switch: off means unchanged behaviour
{
  const a = new AttentionState()
  a.set({ kind: 'video', state: 'playing' }, 0)
  assert.equal(a.holding(10, false), false)
}

console.log('attention tests passed')
