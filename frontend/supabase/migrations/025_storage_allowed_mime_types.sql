-- Limit osborn-storage to what the app writes: chat attachments (images, videos,
-- documents and code files), Notes attachments (any file the user picks, so the
-- common document, archive and audio types), agent session artifacts (text,
-- markdown, html, json), favorites (json) and bug-report logs (text/plain).
-- application/octet-stream stays because browsers send no type for many code files
-- (.go, .rs, .tsx ...), and video/* covers .ts files that browsers type as video.
-- The client sets the type, so this guards against accidents, not abuse.
-- session-shares is a separate bucket.
update storage.buckets
   set allowed_mime_types = array[
     'image/*',
     'video/*',
     'audio/*',
     'text/*',
     'application/json',
     'application/pdf',
     'application/javascript',
     'application/xml',
     'application/rtf',
     'application/zip',
     'application/gzip',
     'application/msword',
     'application/vnd.ms-excel',
     'application/vnd.ms-powerpoint',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
     'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
     'application/vnd.openxmlformats-officedocument.presentationml.presentation',
     'application/x-yaml',
     'application/x-sh',
     'application/octet-stream'
   ]
 where id = 'osborn-storage';
