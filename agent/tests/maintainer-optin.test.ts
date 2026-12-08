import assert from 'node:assert/strict'
import { foldMaintainer, mayAct, makeOptin, spendEntry, sponsorView, type MaintainerEntry } from '../src/maintainer-optin.js'
import { foldCredits, type CreditEntry } from '../src/credit-ledger.js'

const T = '2026-12-03T10:00:00Z'
const file = (repo: string, extra = {}) => JSON.stringify({ optIn: true, repo, maxRunCents: 300, maxDayCents: 500, ...extra })
const admin = { login: 'maint', role: 'admin' }
let n = 0
const id = () => 'e' + ++n
const optin = (repo: string): MaintainerEntry => makeOptin(repo, file(repo), admin, T, id()).entry!

// a repo that never opted in: no issue, no PR, no run, no spend
let st = foldMaintainer([])
for (const a of ['issue', 'pr', 'run'] as const) assert.equal(mayAct(st, 'o/r', a, { cents: 10, balance: 999 }).ok, false)

// the only contact before consent is one offer; never twice, never after a decline
assert.equal(mayAct(st, 'o/r', 'offer').ok, true)
st = foldMaintainer([{ kind: 'offer', id: id(), at: T, repo: 'o/r', url: 'u' }])
assert.equal(mayAct(st, 'o/r', 'offer').ok, false)
assert.equal(mayAct(st, 'o/r', 'issue').ok, false)
st = foldMaintainer([{ kind: 'decline', id: id(), at: T, repo: 'o/r' }])
assert.equal(mayAct(st, 'o/r', 'offer').ok, false)
// a decline is respected even if an opt-in line shows up later
st = foldMaintainer([{ kind: 'decline', id: id(), at: T, repo: 'o/r' }, optin('o/r')])
assert.equal(mayAct(st, 'o/r', 'run', { cents: 10, balance: 99 }).ok, false)
assert.equal(st.errors.length, 1)

// opt-in needs a verified admin/maintainer, a file naming the same repo, sane caps
assert.ok(makeOptin('o/r', file('o/r'), null, T, 'x').refused)
assert.ok(makeOptin('o/r', file('o/r'), { login: 'a', role: 'read' }, T, 'x').refused)
assert.ok(makeOptin('o/r', file('other/r'), admin, T, 'x').refused)  // a copied file opts nobody else in
assert.ok(makeOptin('o/r', file('o/r', { optIn: false }), admin, T, 'x').refused)
assert.ok(makeOptin('o/r', file('o/r', { maxRunCents: 900 }), admin, T, 'x').refused)
assert.ok(makeOptin('o/r', 'nope', admin, T, 'x').refused)
assert.ok(makeOptin('../etc', file('o/r'), admin, T, 'x').refused)

// accept, run one workflow with credit, sponsor sees spend and PR link
const credits: CreditEntry[] = [{ kind: 'donate', id: 'd1', at: T, donor: 'ann', cents: 1000, ref: 'p1' }]
credits.push({ kind: 'allocate', id: 'al1', at: T, donation: 'd1', route: 'upstream:o/r', cents: 1000 })  // a run draws from credit set aside for its repo
const bal = () => foldCredits(credits).allocated['upstream:o/r'] ?? 0
const log: MaintainerEntry[] = [optin('O/R')]
st = foldMaintainer(log)
assert.equal(mayAct(st, 'o/r', 'issue').ok, true)
assert.equal(mayAct(st, 'o/r', 'run', { cents: 400, balance: bal(), now: T }).reason, 'over the per-run cap')
assert.equal(mayAct(st, 'o/r', 'run', { cents: 250, balance: bal(), now: T }).ok, true)
log.push({ kind: 'run_start', id: id(), at: T, repo: 'o/r', run: 'r1', issue: 5, cents: 250 })
st = foldMaintainer(log)
assert.equal(st.reservedCents, 250)
// per-day cap counts the reservation; a new day resets it
assert.equal(mayAct(st, 'o/r', 'run', { cents: 300, balance: bal(), now: T }).reason, 'over the per-day cap')
assert.equal(mayAct(st, 'o/r', 'run', { cents: 300, balance: bal(), now: '2026-12-04T00:00:00Z' }).ok, true)
// the balance minus reservations bounds a run
assert.equal(mayAct(st, 'o/r', 'run', { cents: 250, balance: 400, now: '2026-12-04T00:00:00Z' }).reason, 'not enough unreserved credit')
log.push({ kind: 'run_end', id: id(), at: T, run: 'r1', outcome: 'pr_opened', spentCents: 150, prUrl: 'https://github.com/o/r/pull/9' })
log.push({ kind: 'run_outcome', id: id(), at: T, run: 'r1', outcome: 'merged' })
st = foldMaintainer(log)
assert.equal(st.reservedCents, 0)
assert.deepEqual(sponsorView(st), [{ run: 'r1', repo: 'o/r', issue: 5, cents: 150, open: false, outcome: 'merged', prUrl: 'https://github.com/o/r/pull/9' }])
const sp = spendEntry(st.runs[0], 's1', T)!
credits.push(sp)
assert.equal(bal(), 850)
assert.deepEqual(foldCredits(credits).donations[0].spent, [{ run: 'r1', issue: 5, cents: 150, route: 'upstream:o/r' }])

// bad entries change nothing
st = foldMaintainer([...log, { kind: 'run_end', id: id(), at: T, run: 'r1', outcome: 'closed', spentCents: 1 }, { kind: 'run_end', id: id(), at: T, run: 'zz', outcome: 'closed', spentCents: 1 }, { kind: 'run_start', id: id(), at: T, repo: 'o/r', run: 'r2', issue: 1, cents: 5 }, { kind: 'run_end', id: id(), at: T, run: 'r2', outcome: 'failed', spentCents: 6 }])
assert.equal(st.errors.length, 3)
assert.equal(st.reservedCents, 5)
assert.equal(spendEntry(st.runs[1], 'x', T), null)

// pause blocks everything until resume; decline wins over an earlier opt-in
st = foldMaintainer([...log, { kind: 'pause', id: id(), at: T, repo: 'o/r' }])
assert.equal(mayAct(st, 'o/r', 'pr').ok, false)
st = foldMaintainer([...log, { kind: 'pause', id: id(), at: T, repo: 'o/r' }, { kind: 'resume', id: id(), at: T, repo: 'o/r' }])
assert.equal(mayAct(st, 'o/r', 'pr').ok, true)
st = foldMaintainer([...log, { kind: 'decline', id: id(), at: T, repo: 'o/r' }])
assert.equal(mayAct(st, 'o/r', 'issue').ok, false)

console.log('maintainer-optin ok')
