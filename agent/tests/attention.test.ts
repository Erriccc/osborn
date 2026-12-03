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
const { getVisibleContentNote } = await import('../src/prompts.js')
const { CONTROL_MESSAGE_TYPES } = await import('../src/data-sender-auth.js')

// parse: bad input refused, summary cleaned and clipped
assert.equal(parseAttention(null), null)
assert.equal(parseAttention({ kind: 'audio', state: 'playing' }), null)
assert.equal(parseAttention({ kind: 'video', state: 'rewinding' }), null)
assert.deepEqual(parseAttention({ kind: 'video', state: 'playing' }), { kind: 'video', state: 'playing' })
assert.equal(parseAttention({ kind: 'deck', state: 'paused', summary: 'a\u0000b\n\nc' })!.summary, 'a b c')
assert.equal(parseAttention({ kind: 'deck', state: 'paused', summary: 'x'.repeat(5000) })!.summary!.length, 600)

// no signal: nothing held, nothing on screen
{
  const a = new AttentionState()
  assert.equal(a.holding(1000), false)
  assert.equal(a.visibleSummary(1000), null)
}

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

// visible content: playing or paused summary; closed clears it
{
  const a = new AttentionState()
  a.set({ kind: 'deck', state: 'paused', summary: 'Slide 3: Pricing tiers' }, 0)
  assert.equal(a.visibleSummary(1000), 'Slide 3: Pricing tiers')
  assert.equal(a.holding(1000), false, 'a paused deck does not hold speech')
  a.set({ kind: 'deck', state: 'closed' }, 2000)
  assert.equal(a.visibleSummary(2500), null)
}

// the kill switch: off means unchanged behaviour
{
  const a = new AttentionState()
  a.set({ kind: 'video', state: 'playing', summary: 'x' }, 0)
  assert.equal(a.holding(10, false), false)
  assert.equal(a.visibleSummary(10, false), null)
}

// the note quotes the summary as data and tells the agent not to restate it
{
  const n = getVisibleContentNote('Slide 3: Pricing tiers')
  assert.ok(n.includes('Slide 3: Pricing tiers'))
  assert.ok(/not read it out or restate/i.test(n))
}

assert.equal(CONTROL_MESSAGE_TYPES.has('user_attention'), true)
console.log('attention tests passed')
