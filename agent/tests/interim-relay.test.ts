// Run: npx tsx agent/tests/interim-relay.test.ts
import assert from 'node:assert/strict'
import { createInterimRelay } from '../src/interim-relay.js'
import { heardSlice } from '../src/stale-turn.js'
import { revealedWordCount, splitWords } from '../../frontend/src/lib/live-words.js'

function mk(speaking = false) {
  let t = 1000
  const sent: string[] = []
  const timers: { fn: () => void; at: number; id: number }[] = []
  let n = 0
  const r = createInterimRelay({
    send: (m) => sent.push(m.text),
    clean: (s) => (s.trim() === '<noise>' ? null : s.trim() || null),
    agentSpeaking: () => speaking,
    now: () => t,
    setTimer: (fn, ms) => { const id = ++n; timers.push({ fn, at: t + ms, id }); return id },
    clearTimer: (id) => { const i = timers.findIndex(x => x.id === id); if (i >= 0) timers.splice(i, 1) },
  })
  const advance = (ms: number) => {
    t += ms
    for (const x of [...timers].sort((a, b) => a.at - b.at)) if (x.at <= t) { timers.splice(timers.indexOf(x), 1); x.fn() }
  }
  return { r, sent, advance }
}

{ // replaces whole text, accumulates finals, clears on commit
  const { r, sent, advance } = mk()
  r.onTranscript('hello', false)
  advance(150)
  r.onTranscript('hello there', true)
  advance(150)
  r.onTranscript('how are', false)
  advance(150)
  assert.deepEqual(sent, ['hello', 'hello there', 'hello there how are'])
  r.commit()
  assert.equal(sent.at(-1), '')
  r.commit()
  assert.equal(sent.length, 4, 'no second clear')
}
{ // throttle keeps the latest on the trailing edge
  const { r, sent, advance } = mk()
  r.onTranscript('a', false)
  r.onTranscript('a b', false)
  r.onTranscript('a b c', false)
  assert.deepEqual(sent, ['a'])
  advance(100)
  assert.deepEqual(sent, ['a', 'a b c'])
}
{ // noise dropped; short echo while agent speaks dropped; long one shown
  const { r, sent } = mk(true)
  r.onTranscript('<noise>', false)
  r.onTranscript('yes ok', false)
  assert.deepEqual(sent, [])
  r.onTranscript('wait I have a question', false)
  assert.deepEqual(sent, ['wait I have a question'])
}
{ // stale bubble clears itself
  const { r, sent, advance } = mk()
  r.onTranscript('hello world', false)
  advance(8000)
  assert.deepEqual(sent, ['hello world', ''])
}
const w = splitWords('one two three four five')  // ends at 3, 7, 13, 18, 23
assert.equal(revealedWordCount(w, 0, 14), 0)
assert.equal(revealedWordCount(w, 100, 14), 1, 'the first word lights at once')
assert.equal(revealedWordCount(w, 1000, 14), 3, '14 chars heard: words ending by 14')
assert.equal(revealedWordCount(w, 60000, 14), 5)
assert.equal(revealedWordCount(w, 1000, 0), 0, 'no served rate: no reveal')
assert.deepEqual(splitWords('a bc  d').join(''), 'a bc  d')
{ // the chat lights the words the agent counts as heard on a barge-in (heardSlice)
  const text = 'one two three four five'
  for (let chars = 3; chars < text.length; chars++) {  // at the very end the chat lights all; heardSlice keeps the last word out
    const lit = splitWords(text).slice(0, revealedWordCount(splitWords(text), 1000, chars)).join('').trimEnd()
    assert.equal(lit, heardSlice(text, chars), `same cut at ${chars} chars`)
  }
}
console.log('ok interim-relay + live-words')
