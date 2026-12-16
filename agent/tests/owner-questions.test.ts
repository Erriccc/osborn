import assert from 'node:assert/strict'
import { newest, takenByLiveCall, APP_BOT, LOCAL_MARKER } from '../../frontend/src/lib/owner-questions.js'

// #1102: the agent edits its hand-off in place, so the newest comment is the one edited last.
const old = { body: 'old', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T00:00:00Z' }
const stale = { body: 'stale', created_at: '2026-12-05T00:00:00Z' }
assert.equal(newest([old, stale], () => true), old, 'an older comment edited later wins')
assert.equal(newest([stale, { ...old, updated_at: undefined }], () => true), stale, 'no edit: created_at decides')
assert.equal(newest([], () => true), undefined)

// A take edited into a release is the newest marker, whatever the creation order.
const now = Date.parse('2026-12-10T01:00:00Z')
const marker = (kind: string, created_at: string, updated_at?: string) => ({ user: { login: APP_BOT }, body: `${LOCAL_MARKER}${kind} -->`, created_at, updated_at })
assert.equal(takenByLiveCall([marker('released', '2026-12-10T00:00:00Z', '2026-12-10T00:50:00Z'), marker('taken', '2026-12-10T00:10:00Z')], 'o', now), false)
assert.equal(takenByLiveCall([marker('taken', '2026-12-09T00:00:00Z', '2026-12-10T00:30:00Z')], 'o', now), true, 'age counts from the last edit')

console.log('owner-questions ok')
