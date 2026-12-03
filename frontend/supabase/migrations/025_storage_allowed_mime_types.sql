-- Limit osborn-storage to what the app writes: chat attachments (images, videos,
-- documents and code files), agent session artifacts (text, markdown, html, json),
-- favorites (json) and bug-report logs (text/plain).
-- application/octet-stream stays because browsers send no type for many code files
-- (.go, .rs, .tsx ...), and video/* covers .ts files that browsers type as video.
-- The client sets the type, so this guards against accidents, not abuse.
-- session-shares is a separate bucket.
update storage.buckets
   set allowed_mime_types = array[
     'image/*',
     'video/*',
     'text/*',
     'application/json',
     'application/pdf',
     'application/javascript',
     'application/octet-stream'
   ]
 where id = 'osborn-storage';
