import assert from 'node:assert/strict'
import { CLAIMED_LABEL, claimState, labelNames } from '../src/claim.js'
import { isClaimed, statusOf } from '../../frontend/src/lib/streamer-page.js'

// One GitHub issue fixture goes through the feed's rule (claimState) and the streamer page's (isClaimed via statusOf): same answer.
const now = Date.parse('2026-12-03T12:00:00Z')
const live = 'claim: osborn s1 2026-12-04T00:00:00Z'
const old = 'claim: osborn s1 2026-12-01T00:00:00Z'
const fixtures: { name: string; issue: { labels: any[]; assignee?: object }; comments: string[]; claimed: boolean }[] = [
  { name: 'nothing', issue: { labels: [] }, comments: [], claimed: false },
  { name: 'label only', issue: { labels: [{ name: CLAIMED_LABEL }] }, comments: [], claimed: true },
  { name: 'assignee only', issue: { labels: [], assignee: { login: 'x' } }, comments: [], claimed: false },
  { name: 'expired claim comment, labelled', issue: { labels: [{ name: CLAIMED_LABEL }] }, comments: [old], claimed: true },
  { name: 'live claim comment, labelled', issue: { labels: [{ name: CLAIMED_LABEL }] }, comments: [live], claimed: true },
  { name: 'live claim comment, unlabelled', issue: { labels: [] }, comments: [live], claimed: false },
]
for (const f of fixtures) {
  const feed = claimState({ bodies: f.comments, labelled: labelNames(f.issue).includes(CLAIMED_LABEL), openPr: false, branch: false, now }).claimed
  const page = statusOf({ isPr: false, state: 'open', merged: false, claimed: isClaimed(labelNames(f.issue)) }) === 'claimed'
  assert.equal(feed, f.claimed, `feed: ${f.name}`)
  assert.equal(page, feed, `page vs feed: ${f.name}`)
}
assert.equal(isClaimed([CLAIMED_LABEL]), true, 'isClaimed uses the feed label')
console.log('claim-parity ok')
