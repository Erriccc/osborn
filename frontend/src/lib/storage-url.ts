import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/** The osborn-storage bucket is private (migration 030): reads go through signed URLs. */
export const STORAGE_BUCKET = 'osborn-storage'

/** Signed links last a week: long enough for a chat to be reopened, short enough to lapse. */
export const SIGNED_URL_TTL_SECONDS = 7 * 24 * 60 * 60

/** Path segment safe for a storage key (letters, digits, dash, underscore, dot). */
export const safeSegment = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 128)

/** Sign one object path; null when it cannot be signed. */
export async function signPath(client: SupabaseClient, path: string): Promise<string | null> {
  const { data, error } = await client.storage.from(STORAGE_BUCKET).createSignedUrl(path, SIGNED_URL_TTL_SECONDS)
  return error || !data?.signedUrl ? null : data.signedUrl
}

/**
 * Service-role client for callers with no session (the agent, curl). Null when
 * SUPABASE_SERVICE_ROLE_KEY is not set on this host; the key never leaves the server.
 */
export function serviceStorageClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}
