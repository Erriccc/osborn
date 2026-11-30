'use client'

// The Browser page without its page chrome, for the chat drawer's Browser tab
// (issue #602). It starts watching at once: the tab was opened to look at it.
import { BrowserPanel } from '@/components/BrowserPanel'
import { useDocumentTitle } from '@/lib/use-document-title'

export default function BrowserEmbedPage() {
  useDocumentTitle('Browser')
  return (
    <main className="min-h-screen bg-neutral-950 px-3 py-3">
      <BrowserPanel autoWatch />
    </main>
  )
}
