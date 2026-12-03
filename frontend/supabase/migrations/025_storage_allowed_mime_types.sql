-- Chat attachments: enforce the type limit on the bucket, not only in the browser.
-- Covers what the chat sends: images, videos, PDFs, text and code. Browsers type
-- some code files oddly (.ts as video/mp2t, unknown extensions as octet-stream),
-- so those are covered by video/* and application/octet-stream.
update storage.buckets
   set allowed_mime_types = array[
     'image/*', 'video/*', 'text/*',
     'application/pdf', 'application/json', 'application/javascript',
     'application/octet-stream'
   ]
 where id = 'osborn-storage';
