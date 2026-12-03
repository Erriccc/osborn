import { NextResponse } from 'next/server'
import { findUserSandbox, getOrgSlug } from '@/lib/machines'
import { serviceClient } from '@/lib/sandbox-claims'
import { requireAdmin, AdminAuthError } from '@/lib/admin'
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
 * Body: { action: 'backup' | 'plan' | 'commit' | 'restore', backup?, namemap?, expectOrg? }.
 * backup returns the instances and machine_pool rows (the admin keeps them, HMAC-signed); plan is a dry run; commit
 * refuses without a valid backup or while the running deploy still serves the old org
 * (the deploy's org, FLY_ORG_SLUG else 'personal', must equal expectOrg, and its token must find the first planned machine); restore re-applies the backup. Admin only.
 * The backup hash is keyed with SUPABASE_SERVICE_ROLE_KEY: rotating it invalidates a kept backup.
 */
export async function POST(req: Request) {
  try {
    await requireAdmin()
  } catch (err) {
    const status = err instanceof AdminAuthError ? err.status : 403
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Admin access required' }, { status })
  }
  let body: { action?: string; backup?: Backup; namemap?: NameMap; expectOrg?: string }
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
      const { data, error } = await sb.from('instances').select('user_id, sandbox_id, server_url, sandbox_url, instance_type, sandbox_status, status')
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
        const expect = typeof body.expectOrg === 'string' ? body.expectOrg.trim() : ''
        const result = await commitCutover({
          backup: body.backup,
          secret,
          namemap,
          store,
          deployLive: async (items) => {
            if (!expect || getOrgSlug() !== expect) return false
            // The slug alone passes with the new slug and the old token: the token must also see a planned machine.
            // Any failure to look is "not live" (a 409 that drops a fresh backup), never a 500 that keeps it.
            if (!items.length) return true // pool rows only: no user machine to look for, the slug check stands
            try {
              return (await findUserSandbox(items[0].userId, items[0].to)) !== null
            } catch {
              return false
            }
          },
        })
        return NextResponse.json({ ...result, cutoverAt: new Date().toISOString() })
      }
      case 'restore':
        return NextResponse.json({ restored: await restoreBackup(body.backup as Backup, secret, store) })
      default:
        return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
    }
  } catch (err) {
    if (err instanceof CutoverRefusal) return NextResponse.json({ error: err.message, code: err.code }, { status: 409 })
    console.error('[admin/migrate/cutover]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Cutover step failed' }, { status: 500 })
  }
}
