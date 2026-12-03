-- 027: make the public streamer pages view read-only for anon/authenticated (same pattern as 007).
--
-- 025 granted select on public_streamer_pages but did not strip Supabase's default
-- privileges on new relations, so anon and authenticated also held write grants on
-- the view. Visitors only read it (src/app/s/[slug]/page.tsx); the owner writes the
-- table under RLS (src/app/api/streamer-page/route.ts). 025 is already applied,
-- hence a new file. The table is not touched.
--
-- Idempotent: re-running leaves select as the only grant.

revoke all on public.public_streamer_pages from public, anon, authenticated;
grant select on public.public_streamer_pages to anon, authenticated;
