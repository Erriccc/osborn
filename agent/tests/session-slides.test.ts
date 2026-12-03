// Slides from a session's findings (#835). Run: npx tsx agent/tests/session-slides.test.ts
import assert from 'node:assert/strict'
import { buildDeck, parseSpec, renderDeck } from '../src/session-slides.js'

const spec = `## Goal
Pick a queue for the job runner

## User Context
My private notes: call me at the lab.

## Findings & Resources
### Redis streams fit
- Handles 50k msgs/s on one node (https://redis.io/docs/streams).
- Needs AOF for durability.
### Postgres is enough below 1k/s
- See https://example.com/pg?a=1&b=2.
- Key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAA leaked in a log.
- [private] the client's staging box is /home/ana/secret-project/notes.md
- **Cost**: cheapest option
- Plain bullet finding

## Plan
Do it.
`

const p = parseSpec(spec)
assert.equal(p.goal, 'Pick a queue for the job runner')
assert.deepEqual(p.findings.map((f) => f.heading), ['Redis streams fit', 'Postgres is enough below 1k/s'], 'bullets under a heading belong to it')
assert.equal(p.findings[0].body.length, 2)

const deck = buildDeck(spec)
assert.equal(deck.slides.length, 2)
assert.deepEqual(deck.sources, ['https://redis.io/docs/streams', 'https://example.com/pg?a=1&b=2'])
const all = JSON.stringify(deck)
assert.ok(!/sk-ant-api03/.test(all), 'secrets are redacted')
assert.ok(!/private notes/.test(all), 'user context is never used')

const pub = JSON.stringify(buildDeck(spec, { publicMode: true }))
assert.ok(!/staging box/.test(pub), 'public mode drops tagged-private lines')
assert.ok(!/\/home\/ana/.test(pub))
assert.ok(/staging box/.test(all), 'incognito keeps them')

const html = renderDeck(buildDeck('## Goal\n<script>x</script>\n## Findings & Resources\n- A <b>bold</b> claim https://a.io/x\n'))
assert.ok(!/<script>x/.test(html) && !/<b>bold/.test(html), 'text is escaped')
assert.equal((html.match(/<section class="slide/g) || []).length, 3, 'title + 1 finding + sources')
assert.match(html, /<a href="https:\/\/a\.io\/x"/)
assert.match(html, /Sources/)
assert.equal(buildDeck('## Goal\nx\n').slides.length, 0)
console.log('ok   session-slides')
