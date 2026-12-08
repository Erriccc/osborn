import type { SupabaseClient } from '@supabase/supabase-js'
import type { CutoverStore, InstanceRow, PoolRow } from './org-migration'

/** The columns the cutover reads and flips on `instances`. */
const INSTANCE_COLUMNS = 'user_id, sandbox_id, server_url, sandbox_url, instance_type, sandbox_status, status'

export function supabaseCutoverStore(sb: SupabaseClient): CutoverStore {
  const ok = (r: { error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message) }
  return {
    async listInstances() {
      const r = await sb.from('instances').select(INSTANCE_COLUMNS)
      ok(r)
      return ((r.data as InstanceRow[]) ?? [])
    },
    async updateInstance(userId, patch) { ok(await sb.from('instances').update(patch).eq('user_id', userId)) },
    async listPool() {
      const r = await sb.from('machine_pool').select('id, app_name')
      ok(r)
      return ((r.data as PoolRow[]) ?? [])
    },
    async updatePool(id, appName) { ok(await sb.from('machine_pool').update({ app_name: appName }).eq('id', id)) },
  }
}
