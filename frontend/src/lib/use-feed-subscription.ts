'use client'

import { useCallback, useEffect, useState } from 'react'
import { isSupabaseConfigured } from './supabase'
import { createSupabaseBrowser } from './supabase-browser'
import { emptySubscription, normalizeSubscription, type FeedSubscription } from './feed-subscription'

/** The signed-in user's feed subscription (Supabase feed_subscriptions, one row). `sub` is null until loaded and for guests (no store). */
export function useFeedSubscription() {
  const [sub, setSub] = useState<FeedSubscription | null>(null)
  const [error, setError] = useState<string | null>(null)

  const withUser = useCallback(<T,>(fn: (sb: ReturnType<typeof createSupabaseBrowser>, userId: string) => PromiseLike<T>): Promise<T | undefined> => {
    if (!isSupabaseConfigured()) return Promise.resolve(undefined)
    const sb = createSupabaseBrowser()
    return sb.auth.getUser().then(({ data }) => (data?.user ? fn(sb, data.user.id) : undefined)).catch(() => undefined)
  }, [])

  useEffect(() => {
    void withUser((sb, userId) => sb.from('feed_subscriptions').select('*').eq('user_id', userId).maybeSingle().then(({ data, error: e }) => {
      if (e) { setError(e.message); return }
      setSub(data ? normalizeSubscription(data) : emptySubscription())
    }))
  }, [withUser])

  /** Saves the whole subscription; resolves to an error message, or null once saved. */
  const save = useCallback(async (next: FeedSubscription): Promise<string | null> => {
    const clean = normalizeSubscription(next)
    const err = await withUser((sb, userId) => sb.from('feed_subscriptions')
      .upsert({ user_id: userId, ...clean, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
      .then(({ error: e }) => {
        if (e) return e.message
        setSub(clean); setError(null)
        return null
      }))
    return err === undefined ? 'Sign in to save your feed.' : err
  }, [withUser])

  return { sub, error, save }
}
