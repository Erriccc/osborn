import { NextResponse } from 'next/server'
import { requireAdmin, AdminAuthError } from '@/lib/admin'
import { serviceClient } from '@/lib/sandbox-claims'
import {
  CutoverRefusal,
  backupIsValid,
  commitCutover,
  makeBackup,
  planCutover,
  restoreBackup,
  type Backup,
  type CutoverStore,
  type InstanceRow,
  type NameMap,
  type PoolRow,
} from '@/lib/org-migration'

/**
 * POST /api/admin/migrate/cutover — the gated pointer flip of the org migration (#863).
 * Body: { action: 'backup' | 'plan' | 'commit' | 'restore', backup?, namemap? }.
 * backup returns the instances and machine_pool rows, signed (the admin keeps them);
 * plan is a dry run; commit refuses without a valid backup or while the running
 * deploy's own Fly token cannot see a planned destination app (it still serves the
 * old org); restore re-applies the backup. Admin only.
 */
async function deployCanSee(app: string): Promise<boolean> {
  const token = (process.env.FLY_API_TOKEN || '').trim()
  if (!token || !/^[a-z0-9-]+$/.test(app)) return false
  try {
    const res = await fetch(`https://api.machines.dev/v1/apps/${app}`, { headers: { Authorization: `Bearer ${token}` } })
    return res.ok
  } catch {
    return false
  }
}

export async function POST(req: Request) {
  try {
    await requireAdmin()
  } catch (err) {
    const status = err instanceof AdminAuthError ? err.status : 403
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Admin access required' }, { status })
  }
  let body: { action?: string; backup?: Backup; namemap?: NameMap }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const sb = serviceClient()
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!sb || !secret) return NextResponse.json({ error: 'Server not configured' }, { status: 500 })
  const store: CutoverStore = {
    async listInstances() {
      const { data, error } = await sb.from('instances').select('user_id, sandbox_id, server_url, sandbox_url, instance_type, sandbox_status')
      if (error) throw new Error(error.message)
      return (data ?? []) as InstanceRow[]
    },
    async updateInstance(userId, patch) {
      const { error } = await sb.from('instances').update(patch).eq('user_id', userId)
      if (error) throw new Error(error.message)
    },
    async listPool() {
      const { data, error } = await sb.from('machine_pool').select('id, app_name')
      if (error) throw new Error(error.message)
      return (data ?? []) as PoolRow[]
    },
    async updatePool(id, appName) {
      const { error } = await sb.from('machine_pool').update({ app_name: appName }).eq('id', id)
      if (error) throw new Error(error.message)
    },
  }
  const namemap = body.namemap && typeof body.namemap === 'object' ? body.namemap : {}
  try {
    switch (body.action) {
      case 'backup':
        return NextResponse.json({ backup: makeBackup(await store.listInstances(), await store.listPool(), secret) })
      case 'plan': {
        if (!backupIsValid(body.backup, secret)) throw new CutoverRefusal('no-backup', 'Cutover needs a row backup taken first')
        return NextResponse.json(planCutover(body.backup, namemap))
      }
      case 'commit': {
        const result = await commitCutover({
          backup: body.backup,
          namemap,
          store,
          secret,
          deployLive: deployCanSee,
        })
        return NextResponse.json({ ...result, cutoverAt: new Date().toISOString() })
      }
      case 'restore':
        return NextResponse.json({ restored: await restoreBackup(body.backup as Backup, store, secret) })
      default:
        return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
    }
  } catch (err) {
    if (err instanceof CutoverRefusal) return NextResponse.json({ error: err.message, code: err.code }, { status: 409 })
    console.error('[admin/migrate/cutover]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Cutover step failed' }, { status: 500 })
  }
}
