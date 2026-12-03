import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { foldCredits, readCredits, creditsFile, type CreditEntry } from '../src/credit-ledger.js'

const d = (id: string, cents: number, ref = id): CreditEntry => ({ kind: 'donate', id, at: '', donor: 'ann', cents, ref })
const s = (id: string, cents: number, issue?: number): CreditEntry => ({ kind: 'spend', id, at: '', cents, run: 'r-' + id, issue })

// oldest donation pays first, each donation shows where it went
let st = foldCredits([d('a', 500), d('b', 300), s('s1', 600, 7)])
assert.equal(st.balance, 200)
assert.deepEqual(st.donations.map((x) => x.remaining), [0, 200])
assert.deepEqual(st.donations[1].spent, [{ run: 'r-s1', issue: 7, cents: 100 }])
assert.deepEqual(st.errors, [])

// refused entries never change a balance
st = foldCredits([d('a', 500), s('s1', 600), d('a', 9), d('c', 100, 'a'), s('s2', 0)])
assert.equal(st.balance, 500)
assert.equal(st.errors.length, 4)  // overspend, duplicate id, replayed payment ref, zero spend

// a non-string payment ref is refused, so a replay of it cannot credit twice
assert.equal(foldCredits([{ ...d('a', 5), ref: {} as any }, { ...d('b', 5), ref: {} as any }]).balance, 0)

// per-issue cap
assert.equal(foldCredits([d('a', 900), s('s1', 400, 1), s('s2', 200, 1)], { perIssueCapCents: 500 }).balance, 500)
assert.equal(foldCredits([d('a', 900), s('s1', 400, 1), s('s2', 100, 1)], { perIssueCapCents: 500 }).balance, 400)
// an issue given as text cannot be counted apart from the number and slip past the cap
assert.equal(foldCredits([d('a', 900), s('s1', 400, 1), { ...s('s2', 400), issue: '1' as any }], { perIssueCapCents: 500 }).balance, 500)

// refund only unspent credit; expiry removes the rest from the balance
st = foldCredits([d('a', 500), s('s1', 300), { kind: 'refund', id: 'r', at: '', donation: 'a', cents: 300 }, { kind: 'refund', id: 'r2', at: '', donation: 'a', cents: 200 }])
assert.equal(st.balance, 0); assert.equal(st.errors.length, 1)
st = foldCredits([d('a', 500), { kind: 'expire', id: 'e', at: '', donation: 'a' }, s('s1', 1)])
assert.equal(st.balance, 0); assert.equal(st.errors.length, 1)

// property: after any sequence the balance equals donations minus spends minus refunds minus expired remainder, and is never negative
let seed = 7; const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n
for (let t = 0; t < 300; t++) {
  const log: CreditEntry[] = []
  for (let i = 0; i < 25; i++) {
    const k = rnd(4), id = 'x' + i
    if (k === 0) log.push(d(id, 1 + rnd(500)))
    else if (k === 1) log.push(s(id, 1 + rnd(400), rnd(3)))
    else if (k === 2) log.push({ kind: 'refund', id, at: '', donation: 'x' + rnd(i + 1), cents: 1 + rnd(300) })
    else log.push({ kind: 'expire', id, at: '', donation: 'x' + rnd(i + 1) })
  }
  const f = foldCredits(log)
  assert.ok(f.balance >= 0)
  for (const x of f.donations) {
    assert.ok(x.remaining >= 0)
    assert.equal(x.cents, x.remaining + x.refunded + x.spent.reduce((n, y) => n + y.cents, 0))
  }
  assert.equal(f.balance, f.donations.filter((x) => !x.expired).reduce((n, x) => n + x.remaining, 0))
}

// file reader skips torn lines and a missing file
const dir = mkdtempSync(join(tmpdir(), 'credits-'))
process.env.OSBORN_HOME = mkdtempSync(join(tmpdir(), 'credits-home-'))
assert.deepEqual(readCredits(dir), { entries: [] })  // no log yet is not an error
mkdirSync(join(process.env.OSBORN_HOME, 'credits'))
writeFileSync(creditsFile(dir), JSON.stringify(d('a', 5)) + '\n{torn\n')
assert.equal(readCredits(dir).entries.length, 1)
writeFileSync(creditsFile(dir), 'x'.repeat(1_000_001))
assert.equal(readCredits(dir).refused, 'too large')
console.log('credit-ledger ok')
