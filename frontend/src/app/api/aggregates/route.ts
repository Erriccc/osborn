import { NextResponse } from 'next/server'
import { serviceClient } from '@/lib/sandbox-claims'
import { bearerToken, syncTokenUserId } from '@/lib/sync-token-auth'

/**
 * POST /api/aggregates: an opt-in usage aggregate from the agent (#846). The sync token names the account;
 * the body must be exactly the allowlisted shape (counts and tool names, no other field), else 400.
 * Keep TOOL_NAME in step with agent/src/aggregate-upload.ts.
 */
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,79}( → [A-Za-z][A-Za-z0-9_.:-]{0,79})?$/
const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 2_000_000_000
const rowsOk = (xs: unknown): xs is { name: string; count: number }[] =>
  Array.isArray(xs) && xs.length <= 50 && xs.every(x => x && typeof x === 'object' && Object.keys(x).sort().join() === 'count,name' && typeof x.name === 'string' && TOOL_NAME.test(x.name) && whole(x.count))

export async function POST(request: Request) {
  const token = bearerToken(request)
  if (token.length < 16) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const raw = await request.text()
  if (raw.length > 16_000) return NextResponse.json({ error: 'body too large' }, { status: 413 })
  let b: any
  try { b = JSON.parse(raw) } catch { return NextResponse.json({ error: 'invalid request' }, { status: 400 }) }
  const shape = b && typeof b === 'object' && Object.keys(b).sort().join() === 'delegations,pairs,subAgentRuns,toolCalls,tools,v'
  if (!shape || b.v !== 1 || !whole(b.toolCalls) || !whole(b.delegations) || !whole(b.subAgentRuns) || !rowsOk(b.tools) || !rowsOk(b.pairs)) {
    return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  }
  const admin = serviceClient()
  if (!admin) return NextResponse.json({ error: 'not configured' }, { status: 503 })
  const userId = await syncTokenUserId(admin, token)
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { error } = await admin.from('usage_aggregates').insert({
    user_id: userId, tool_calls: b.toolCalls, delegations: b.delegations, sub_agent_runs: b.subAgentRuns, tools: b.tools, pairs: b.pairs,
  })
  if (error) return NextResponse.json({ error: 'not saved' }, { status: 500 })
  return NextResponse.json({ ok: true })
}
