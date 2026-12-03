-- Limit osborn-storage to what the app writes: chat attachments (images, videos,
-- documents and code files), Notes attachments (the common document, archive, audio
-- and font types, with the alternate names Windows and older browsers give them, e.g.
-- application/x-zip-compressed for .zip; a Notes file of any other typed format, such
-- as an .exe, is refused by design), agent session artifacts (text, markdown, html,
-- json), favorites (json) and bug-report logs (text/plain).
-- application/octet-stream stays because browsers send no type for many code files
-- (.go, .tsx ...), video/* covers .ts files that browsers type as video, and
-- application/rls-services+xml is what /etc/mime.types (Firefox on Linux) gives .rs.
-- The client sets the type, so this guards against accidents, not abuse.
-- session-shares is a separate bucket.
update storage.buckets
   set allowed_mime_types = array[
     'image/*',
     'video/*',
     'audio/*',
     'font/*',
     'message/rfc822',
     'application/postscript',
     'text/*',
     'application/json',
     'application/pdf',
     'application/javascript',
     'application/xml',
     'application/rtf',
     'application/zip',
     'application/x-zip-compressed',
     'application/gzip',
     'application/x-gzip',
     'application/x-tar',
     'application/x-7z-compressed',
     'application/vnd.rar',
     'application/x-rar-compressed',
     'application/epub+zip',
     'application/vnd.oasis.opendocument.text',
     'application/vnd.oasis.opendocument.spreadsheet',
     'application/vnd.oasis.opendocument.presentation',
     'application/msword',
     'application/vnd.ms-excel',
     'application/vnd.ms-powerpoint',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
     'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
     'application/vnd.openxmlformats-officedocument.presentationml.presentation',
     'application/x-javascript',
     'application/x-yaml',
     'application/yaml',
     'application/x-sh',
     'application/rls-services+xml',
     'application/octet-stream'
   ]
 where id = 'osborn-storage';
