-- 029: cloud project memory (#626 part 3, #583).
--
-- A mirror of the local project index, so agents on GitHub Actions, cloud
-- sessions and other machines can read prior decisions over the network.
-- Decisions, summaries and findings only, already redacted by the writer;
-- raw transcripts are never stored. Workers are meant to be read-only; the
-- read-only worker role/token is NOT built yet (today a reader needs the
-- owner's JWT or the service role). Writes come from the owner's agent
-- through the service role.
--
-- NOT APPLIED automatically.

create extension if not exists vector with schema extensions;

create table if not exists public.project_memory (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  -- repo slug `owner/name` (the project's server link, project_repos), not a folder path;
  -- projects with no linked repo are not mirrored (they stay local)
  project text not null check (char_length(project) between 1 and 200),
  kind text not null check (kind in ('decision', 'summary', 'finding')),
  -- stable key from the local index row, so re-mirroring upserts, not duplicates
  source_key text not null check (char_length(source_key) <= 300),
  body text not null check (char_length(body) <= 4000),
  -- dimension must equal EMBED_DIM in agent/src/session-store.ts (model: EMBED_MODEL)
  embedding extensions.vector(1024),
  -- EMBED_MODEL that produced the vector; vectors of different models are not comparable
  embed_model text check (embed_model is null or char_length(embed_model) <= 200),
  recorded_at timestamptz not null default now(),
  unique (owner_id, project, source_key)
);

create index if not exists project_memory_lookup
  on public.project_memory (owner_id, project, recorded_at desc);
create index if not exists project_memory_embedding
  on public.project_memory using hnsw (embedding extensions.vector_cosine_ops);

alter table public.project_memory enable row level security;
revoke all on public.project_memory from public, anon, authenticated;
grant select on public.project_memory to authenticated;
grant select, insert, update, delete on table public.project_memory to service_role;

-- Read-only for the owner's own signed-in clients. No insert/update/delete
-- policy: only the service role (which bypasses RLS) writes.
drop policy if exists project_memory_owner_read on public.project_memory;
create policy project_memory_owner_read on public.project_memory
  for select to authenticated
  using (owner_id = auth.uid());
