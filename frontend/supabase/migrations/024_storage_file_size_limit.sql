-- Chat attachments now include videos. Cap uploads at 50 MB (the Supabase free
-- plan's per-file ceiling) so the bucket and the client check in
-- frontend/src/lib/supabase.ts (MAX_UPLOAD_BYTES) agree.
update storage.buckets
   set file_size_limit = 52428800
 where id = 'osborn-storage';
