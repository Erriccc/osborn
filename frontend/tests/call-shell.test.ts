// Run: cd frontend && npx --yes tsx tests/call-shell.test.ts
// #831: the call shell keeps one LiveKit room alive across routes. Rules:
// the room connects only on /chat (and sub-routes); the call bar shows only
// while connected and away from /chat.
import assert from 'node:assert/strict'
import { shouldConnectOnRoute, callBarVisible, liveChatUrl, callKeepAlive, shellMountsCall, callTargetChanged, callBarLabel, holdAgentMessage, heldReplay, type HeldAgentState } from '../src/lib/call-shell'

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

// "Return to call" lands on /chat with the live query, minus one-shot launch params.
assert.equal(liveChatUrl(''), '/chat')
assert.equal(liveChatUrl(null), '/chat')
assert.equal(liveChatUrl('session=s1&workingDirectory=%2Fw'), '/chat?session=s1&workingDirectory=%2Fw')
assert.equal(liveChatUrl('session=s1&prompt=hi'), '/chat?session=s1', 'a seed prompt does not ride back')

// The shell mounts on /chat, and off it only while the call is kept alive.
assert.equal(shellMountsCall({ pathname: '/chat', keepAlive: false }), true)
assert.equal(shellMountsCall({ pathname: '/dashboard', keepAlive: false }), false, 'opening another page wakes nothing')
assert.equal(shellMountsCall({ pathname: '/dashboard', keepAlive: true }), true)
assert.equal(callKeepAlive({ ended: false, connecting: true, hasToken: false }), true)
assert.equal(callKeepAlive({ ended: false, connecting: false, hasToken: true }), true)
assert.equal(callKeepAlive({ ended: true, connecting: false, hasToken: true }), false, 'End drops it')
assert.equal(callKeepAlive({ ended: false, connecting: false, hasToken: false }), false)

// Entering /chat: the same session reuses the room; another session or a seeded launch is a new call.
assert.equal(callTargetChanged('session=a', 'session=a'), false)
assert.equal(callTargetChanged('', ''), false)
assert.equal(callTargetChanged('session=a', 'session=b'), true)
assert.equal(callTargetChanged('session=a', 'session=a&prompt=hi'), true)

assert.equal(callBarLabel('/home/u/proj/'), 'Connected to proj')
assert.equal(callBarLabel(null), 'Call live')

// A request or mode sent while the chat is unmounted is handed to the chat that mounts again.
const held: HeldAgentState = {}
holdAgentMessage(held, { type: 'agent_ready', approvalMode: 'ask', projectMode: 'incognito' })
holdAgentMessage(held, { type: 'permission_request', requestId: 'r1', toolName: 'Bash' })
assert.deepEqual(heldReplay(held), [
  { type: 'approval_mode', mode: 'ask' }, { type: 'project_mode', mode: 'incognito' },
  { type: 'permission_request', requestId: 'r1', toolName: 'Bash' },
])
holdAgentMessage(held, { type: 'approval_mode', mode: 'allow-all' })
holdAgentMessage(held, { type: 'permission_auto_approved', requestId: 'r1' })
assert.deepEqual(heldReplay(held), [{ type: 'approval_mode', mode: 'allow-all' }, { type: 'project_mode', mode: 'incognito' }])
assert.deepEqual(heldReplay({}), [])

console.log('call-shell tests passed')
