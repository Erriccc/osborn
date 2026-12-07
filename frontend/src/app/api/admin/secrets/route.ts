import { NextResponse } from 'next/server'
import { requireAdmin, AdminAuthError } from '@/lib/admin'
import { serviceClient } from '@/lib/sandbox-claims'
import { wakeUserAgent, lookupSandbox } from '@/lib/connect-agent'
import { pickWritableValues, splitByWriteChannel, validateProviderPin, tallyOutcomes } from '@/lib/admin-secrets'
import { setMachineEnv, isMachinesConfigured } from '@/lib/machines'

/**
 * /api/admin/secrets — read and change the model-provider keys and routing on
 * user machines, fleet-wide or one user at a time.
 *
 * Auth is enforced SERVER-SIDE on every request (requireAdmin, lib/admin.ts);
 * the /admin page's own gate is cosmetic. Values are read with the SERVICE ROLE
 * key because instances.sync_token is closed to anon/authed clients.
 *
 * TWO CHANNELS, TWO TRUST LEVELS
 * Credentials go through each AGENT's /secrets endpoint. A machine resolves its
 * keys at boot from two layers and the volume store WINS — hydrateSecretsIntoEnv()
 * copies ~/.osborn/secrets.json over the Fly machine env — so for credentials the
 * store is the authoritative layer and writing Fly config would be ignored. The
 * cost: /secrets lives on the agent, so a stopped machine cannot be written to
 * without starting it. `wakeSleeping` makes that explicit rather than silently
 * billing for a fleet wake-up; sleeping machines are reported as 'skipped' so a
 * half-applied fleet is never mistaken for a done one.
 *
 * Routing (provider/model) goes to the FLY MACHINE CONFIG instead — see the
 * trust-boundary note on setMachineEnv (lib/machines.ts). Routing is read at
 * boot, so it lands on the machine's next start.
 *
 * Secret VALUES are never returned — the agent reports masked status only.
 */

export const dynamic = 'force-dynamic'

const AGENT_TIMEOUT_MS = 15_000

interface InstanceRow { user_id: string; sandbox_id: string | null; sync_token: string | null }

/** One agent call with a hard timeout — one unreachable machine must not hang the fleet request. */
async function agentFetch(agentUrl: string, token: string, init: RequestInit & { path: string }) {
  try {
    const res = await fetch(`${agentUrl}${init.path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(AGENT_TIMEOUT_MS),
      cache: 'no-store',
    })
    const body = await res.json().catch(() => null)
    return { ok: res.ok, status: res.status, body }
  } catch (e) {
    const name = (e as Error).name
    return { ok: false, status: 0, body: null, error: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : (e as Error).message }
  }
}

async function loadInstances(userIds?: string[]) {
  const sb = serviceClient()
  if (!sb) return { error: 'Server not configured' as const, rows: [] as InstanceRow[] }
  let q = sb.from('instances').select('user_id, sandbox_id, sync_token')
  if (userIds?.length) q = q.in('user_id', userIds)
  const { data, error } = await q
  if (error) {
    console.error('[admin/secrets] instances read failed:', error.message)
    return { error: 'Could not read machines' as const, rows: [] as InstanceRow[] }
  }
  return { error: null, rows: (data ?? []) as InstanceRow[] }
}

/**
 * POST /api/admin/secrets — set or clear keys on one user, several, or the fleet.
 *
 * Body: {
 *   values: { KEY: string },      // '' clears a key
 *   userIds?: string[],           // omitted / empty = every machine
 *   wakeSleeping?: boolean,       // default false: stopped machines are skipped, not started
 * }
 *
 * Returns a per-machine result. `applied` machines re-resolved their provider
 * live (the agent's /secrets handler does that and restarts the session before
 * its next turn); `skipped` ones keep their old keys until they are written again.
 */
export async function POST(req: Request) {
  try {
    await requireAdmin()
  } catch (err) {
    const status = err instanceof AdminAuthError ? err.status : 403
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Admin access required' }, { status })
  }

  let parsed: { values?: Record<string, unknown>; userIds?: unknown; wakeSleeping?: unknown }
  try {
    parsed = await req.json()
  } catch {
    return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 })
  }

  const rawValues = parsed?.values

  const picked = pickWritableValues(rawValues)
  if (!picked.ok) return NextResponse.json({ error: picked.error }, { status: 400 })
  const { values } = picked
  // A pin the agent would drop as unrecognised must fail here, or the operator
  // is told the fleet moved when it did not.
  const pinError = validateProviderPin(values)
  if (pinError) return NextResponse.json({ error: pinError }, { status: 400 })

  const userIds = Array.isArray(parsed.userIds) ? parsed.userIds.filter((v): v is string => typeof v === 'string') : undefined
  const wakeSleeping = parsed.wakeSleeping === true
  // Two channels, two trust levels. Credentials go through the agent (live, but
  // the endpoint is authenticated by the user's own sync token). Routing goes
  // onto the Fly machine config, which needs FLY_API_TOKEN — so a user cannot
  // point their own machine at an expensive model billed to a shared key.
  const { credentials, routing } = splitByWriteChannel(values)

  // Without FLY_API_TOKEN every routing write fails identically; say so once
  // rather than returning 31 rows of the same error (mirrors api/admin/update).
  if (Object.keys(routing).length > 0 && !isMachinesConfigured()) {
    return NextResponse.json({ error: 'Fly is not configured on this deployment; cannot write machine routing' }, { status: 500 })
  }

  const { error, rows } = await loadInstances(userIds)
  if (error) return NextResponse.json({ error }, { status: 500 })
  if (rows.length === 0) return NextResponse.json({ error: 'No machines matched' }, { status: 404 })

  // Bounded concurrency. A naive Promise.all over the whole table fires one Fly
  // config POST (and possibly a machine wake) per row at once — 31 for the
  // current fleet — against an API the rest of the app touches one machine at a
  // time. Six at a time keeps a fleet-wide apply quick without that burst.
  const applyToRow = async (row: InstanceRow) => {
    const base = { user_id: row.user_id, sandbox_id: row.sandbox_id }
    if (!row.sandbox_id || !row.sync_token) return { ...base, status: 'no-machine' as const }

    // Routing first: a Fly config POST replaces the machine in place, so doing it
    // after a live /secrets write would discard the re-resolve we just triggered.
    let routingNote: string | undefined
    if (Object.keys(routing).length > 0) {
      const r = await setMachineEnv(row.sandbox_id, routing)
      if (r.status === 'failed' || r.status === 'unsettled') {
        return { ...base, status: 'failed' as const, reason: `routing: ${r.reason ?? 'config write failed'}` }
      }
      if (r.status === 'no-machine') return { ...base, status: 'no-machine' as const }
      if (r.status === 'skipped-running') {
        if (Object.keys(credentials).length === 0) {
          return { ...base, status: 'skipped-running' as const, reason: 'machine is running; routing is written only to a stopped machine' }
        }
        routingNote = 'routing skipped: machine is running'
      } else {
        // Config is read at boot, so it is live only from the next start.
        routingNote = 'routing applied, effective on next start'
      }
    }
    // Distinct from 'applied': the config is written but the agent only reads it
    // at boot, so tallyOutcomes/isPartialRollout must not count it as live.
    if (Object.keys(credentials).length === 0) return { ...base, status: 'applied-on-next-start' as const, note: routingNote }

    const sb = await lookupSandbox(row.user_id, row.sandbox_id)
    if (!sb?.previewUrl) return { ...base, status: 'unreachable' as const, note: routingNote }

    let agentUrl = sb.previewUrl
    if (sb.status !== 'running') {
      // Carries routingNote: the routing half may already have landed on this
      // machine, and reporting a bare 'skipped-asleep' would make the caller warn
      // that it still holds its previous settings when it does not.
      if (!wakeSleeping) return { ...base, status: 'skipped-asleep' as const, note: routingNote }
      // Default restartIfUnhealthy: this branch runs only when the machine was
      // NOT running, so there is no live session to cut, and the health wait it
      // brings is what stops the POST below landing on an agent that is not yet
      // answering and reporting a false 'failed'.
      const woke = await wakeUserAgent(row.user_id, row.sandbox_id, async () => row.sync_token ?? undefined)
      if (!woke.ok) return { ...base, status: 'wake-failed' as const, reason: woke.reason }
      agentUrl = woke.agentUrl
    }

    const res = await agentFetch(agentUrl, row.sync_token, {
      path: '/secrets',
      method: 'POST',
      body: JSON.stringify(credentials),
    })
    if (!res.ok) return { ...base, status: 'failed' as const, http: res.status, reason: (res as { error?: string }).error ?? null }

    const body = res.body as { set?: string[]; deleted?: string[]; rejected?: string[]; provider?: string; restartScheduled?: boolean } | null
    // An older agent image does not know the newer keys and drops them. Without
    // this the machine would be reported 'applied' with an empty set and the
    // operator told the fleet moved when it did not.
    const rejectedByAgent = body?.rejected ?? []
    if (rejectedByAgent.length) {
      return {
        ...base,
        status: 'rejected-by-agent' as const,
        reason: `agent image too old for: ${rejectedByAgent.join(', ')}`,
        // What DID land on this machine, so a partial write is not read as a total one.
        set: body?.set ?? [],
        deleted: body?.deleted ?? [],
        note: routingNote,
      }
    }
    return {
      ...base,
      status: 'applied' as const,
      note: routingNote,
      set: body?.set ?? [],
      deleted: body?.deleted ?? [],
      // What the machine is actually answering on now — the point of the whole route.
      provider: body?.provider ?? null,
      restart_scheduled: body?.restartScheduled ?? false,
    }
  }

  const results: Awaited<ReturnType<typeof applyToRow>>[] = []
  const CONCURRENCY = 6
  for (let i = 0; i < rows.length; i += CONCURRENCY) {
    results.push(...await Promise.all(rows.slice(i, i + CONCURRENCY).map(applyToRow)))
  }

  const tally = tallyOutcomes(results)
  console.log(`[admin/secrets] wrote [${Object.keys(values).join(',')}] to ${rows.length} machine(s): ${JSON.stringify(tally)}`)

  return NextResponse.json({ results, tally, keys: Object.keys(values) }, { headers: { 'Cache-Control': 'no-store' } })
}
