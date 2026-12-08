-- Make the osborn-storage bucket private and scope it per user (#971).
--
-- Before: the bucket was public (anyone with a URL could read) and its policies
-- let anonymous clients write. After: no anonymous read or write; a signed-in
-- user reads, writes and deletes only objects whose first path segment is their
-- own user id ({userId}/...). Readers hand out signed URLs (createSignedUrl);
-- links of the old form /storage/v1/object/public/osborn-storage/... stop working.
--
-- Server code that must write for a caller with no session (the agent's
-- artifact upload, the send-media skill) uses the service role, which bypasses
-- these policies; see frontend/src/app/api/upload/route.ts.

update storage.buckets
   set public = false
 where id = 'osborn-storage';

-- Drop every earlier policy that names this bucket, whatever it was called.
do $$
declare p record;
begin
  for p in
    select policyname
      from pg_policies
     where schemaname = 'storage'
       and tablename = 'objects'
       and (coalesce(qual, '') like '%osborn-storage%' or coalesce(with_check, '') like '%osborn-storage%')
  loop
    execute format('drop policy %I on storage.objects', p.policyname);
  end loop;
end $$;

create policy "osborn-storage: owner reads"
  on storage.objects for select to authenticated
  using (bucket_id = 'osborn-storage' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "osborn-storage: owner inserts"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'osborn-storage' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "osborn-storage: owner updates"
  on storage.objects for update to authenticated
  using (bucket_id = 'osborn-storage' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'osborn-storage' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "osborn-storage: owner deletes"
  on storage.objects for delete to authenticated
  using (bucket_id = 'osborn-storage' and (storage.foldername(name))[1] = auth.uid()::text);
