-- Per-user feed subscriptions (#568): what a developer follows (topic, repo, language, streamer).
-- One row per user. The feed itself stores nothing: the frontend passes these lists to the agent's
-- GET /feed, which reads GitHub on each call. Limits mirror parseSubscription in agent/src/feed-fetch.ts.

create table if not exists public.feed_subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  topics text[] not null default '{}' check (cardinality(topics) <= 50),
  repos text[] not null default '{}' check (cardinality(repos) <= 50),
  languages text[] not null default '{}' check (cardinality(languages) <= 50),
  streamers text[] not null default '{}' check (cardinality(streamers) <= 50),
  updated_at timestamptz not null default now()
);

alter table public.feed_subscriptions enable row level security;

drop policy if exists "feed_subscriptions_select_own" on public.feed_subscriptions;
create policy "feed_subscriptions_select_own" on public.feed_subscriptions
  for select using (auth.uid() = user_id);
drop policy if exists "feed_subscriptions_insert_own" on public.feed_subscriptions;
create policy "feed_subscriptions_insert_own" on public.feed_subscriptions
  for insert with check (auth.uid() = user_id);
drop policy if exists "feed_subscriptions_update_own" on public.feed_subscriptions;
create policy "feed_subscriptions_update_own" on public.feed_subscriptions
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "feed_subscriptions_delete_own" on public.feed_subscriptions;
create policy "feed_subscriptions_delete_own" on public.feed_subscriptions
  for delete using (auth.uid() = user_id);
