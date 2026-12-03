// Run: cd frontend && npx --yes tsx tests/call-shell.test.ts
// #831: the call shell keeps one LiveKit room alive across routes. Rules:
// the room connects only on /chat (and sub-routes); the call bar shows only
// while connected and away from /chat.
import assert from 'node:assert/strict'
import { shouldConnectOnRoute, callBarVisible, liveChatUrl } from '../src/lib/call-shell'

for (const p of ['/chat', '/chat/', '/chat/abc', '/chat?x=1']) {
  assert.equal(shouldConnectOnRoute(p), true, `connect on ${p}`)
}
for (const p of ['/dashboard', '/', '/login', '/settings', '/chatty', '/dashboard/chat', '/meeting-canvas', '']) {
  assert.equal(shouldConnectOnRoute(p), false, `no connect on ${p}`)
}

for (const p of ['/dashboard', '/', '/settings', '/dashboard/sessions']) {
  assert.equal(callBarVisible({ pathname: p, connected: true }), true, `bar on ${p} when connected`)
  assert.equal(callBarVisible({ pathname: p, connected: false }), false, `no bar on ${p} when not connected`)
}
for (const p of ['/chat', '/chat/abc']) {
  assert.equal(callBarVisible({ pathname: p, connected: true }), false, `no bar on ${p}`)
  assert.equal(callBarVisible({ pathname: p, connected: false }), false)
}

// "Return to call" must land on the chat route.
const url = (liveChatUrl as (...a: any[]) => string)({ agentUrl: 'http://localhost:8741', sessionId: 's1' })
assert.equal(typeof url, 'string')
assert.ok(url.startsWith('/chat'), `liveChatUrl goes to /chat, got ${url}`)
assert.equal(shouldConnectOnRoute(url), true)

console.log('call-shell tests passed')
