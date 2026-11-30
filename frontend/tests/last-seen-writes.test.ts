// "Last active" in /admin reads instances.last_seen, so connecting to a machine must write it.
// npx tsx frontend/tests/last-seen-writes.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { touchLastSeen } from '../src/lib/last-seen'

const rd = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8')
const src = readFileSync(new URL('../src/app/api/sandbox/route.ts', import.meta.url), 'utf8')
const action = (name: string) => { const i = src.indexOf(`case '${name}': {`); return src.slice(i, src.indexOf('\n    case ', i + 10)) }
assert.ok(action('connect-room').includes('touchLastSeen(supabase, user.id)'), 'connecting records activity')
assert.ok(action('heartbeat').includes('touchLastSeen(supabase, user.id)'), 'the heartbeat records activity')
const prov = rd('../src/components/ChatSessionProvider.tsx')
assert.ok(prov.includes("action: 'heartbeat'") && prov.includes('HEARTBEAT_MS = 5 * 60 * 1000') && /setInterval\(beat, HEARTBEAT_MS\)/.test(prov), 'a connected chat sends the heartbeat every 5 min')
assert.ok(/if \(!connected \|\| !activeSandboxId\) return\n    const beat/.test(prov), 'only while connected')
assert.ok(/\.then\(\(\{ error \}\) => \{ if \(error\) console\.warn\([^]*?\(\) => \{\}\)/.test(rd('../src/lib/last-seen.ts')), 'the write runs (a Supabase builder only sends when thenned), logs a failure, and never fails the request')
assert.ok(!src.includes("case 'keepalive'"), 'the unsent keepalive action is gone')

const calls: any[] = []
const client: any = { from: (t: string) => ({ update: (v: any) => ({ eq: (c: string, id: string) => { calls.push({ t, v, c, id }); return Promise.resolve({ error: { message: 'boom' } }) } }) }) }
touchLastSeen(client, 'u1')
assert.equal(calls.length, 1) // the write is made synchronously
assert.deepEqual([calls[0].t, calls[0].c, calls[0].id], ['instances', 'user_id', 'u1'])
assert.ok(!Number.isNaN(Date.parse(calls[0].v.last_seen)))
assert.doesNotThrow(() => touchLastSeen({ from: () => { throw new Error('x') } } as any, 'u2'), 'a throwing client never reaches the caller')
console.log('last-seen-writes: ok')
