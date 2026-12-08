-- 028: one GitHub repo per project, per account (#653).
--
-- Follow-through files a project's open items only into the repo linked here.
-- The agent never names the repo: it sends a project id and the server looks the
-- link up. A row is written only by POST /api/project-repo after the user's
-- explicit confirmation (link an existing repo, or create a new private one).
--
--   project_id    `git:<owner/repo>` (the folder's github.com origin, lowercased)
--                 or `dir:<16 hex>` (a hash of the folder path); see
--                 frontend/src/lib/project-repo.ts PROJECT_ID_RE
--   github_repo   `owner/name` the server's GitHub token can push to
--   confirmed_at  when the user confirmed the link
--
-- Writes go through the service role only. A signed-in user may read their own rows.

create table if not exists public.project_repos (
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id text not null check (length(project_id) <= 210),
  github_repo text not null check (length(github_repo) <= 201),
  confirmed_at timestamptz not null default now(),
  primary key (user_id, project_id)
);

alter table public.project_repos enable row level security;
revoke all on table public.project_repos from public, anon, authenticated;
grant select on table public.project_repos to authenticated;
grant select, insert, update, delete on table public.project_repos to service_role;

drop policy if exists project_repos_owner_read on public.project_repos;
create policy project_repos_owner_read on public.project_repos
  for select to authenticated
  using (auth.uid() = user_id);
