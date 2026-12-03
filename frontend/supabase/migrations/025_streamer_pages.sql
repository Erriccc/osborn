-- 025: streamer project pages (#563, slice 1 of #562).
--
-- One row per page: the owner's ordered list of GitHub issues and PRs plus a
-- short note each. GitHub stays the source of truth; status is read at request
-- time, never stored here. The page names no credit amounts (slice 3).
--
-- One page per owner for now (owner_id unique).
-- items: [{"repo":"owner/name","number":12,"note":"..."}] in display order.
-- Visitors read through the public_streamer_pages view (anon); only the owner
-- writes, through RLS.
--
-- NOT APPLIED automatically.

create table if not exists public.streamer_pages (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references auth.users(id) on delete cascade,
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  title text not null default '' check (char_length(title) <= 120),
  live_url text check (live_url is null or live_url ~ '^https://'),
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) <= 50),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.streamer_pages enable row level security;

drop policy if exists streamer_pages_owner on public.streamer_pages;
create policy streamer_pages_owner on public.streamer_pages
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

create or replace view public.public_streamer_pages as
  select slug, title, live_url, items, updated_at from public.streamer_pages;

grant select on public.public_streamer_pages to anon, authenticated;
