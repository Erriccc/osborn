-- 026: opt-in usage aggregates (#846, part of #379).
--
-- One row per upload: allowlisted counts only (tool call totals and top tool / tool-pair counts), never text.
-- Written only by POST /api/aggregates with the service role, after the machine's sync token names the account.
-- No client policy: RLS on with no policy denies every anon and authenticated read and write.
--
-- NOT APPLIED automatically.

create table if not exists public.usage_aggregates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  tool_calls integer not null check (tool_calls >= 0),
  delegations integer not null check (delegations >= 0),
  sub_agent_runs integer not null check (sub_agent_runs >= 0),
  tools jsonb not null check (jsonb_typeof(tools) = 'array' and jsonb_array_length(tools) <= 50),
  pairs jsonb not null check (jsonb_typeof(pairs) = 'array' and jsonb_array_length(pairs) <= 50),
  created_at timestamptz not null default now()
);

create index if not exists usage_aggregates_user_idx on public.usage_aggregates (user_id, created_at desc);
alter table public.usage_aggregates enable row level security;
