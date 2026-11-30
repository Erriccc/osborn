import { notFound } from 'next/navigation'
import { BrowserTabFixture } from './browser-tab-fixture'

// Dev-only fixture: the chat drawer opened on its Browser tab, for screenshots
// (scripts/ui-shots.mjs). 404 in production builds.
export default function BrowserTabFixturePage() {
  if (process.env.NODE_ENV === 'production') notFound()
  return <BrowserTabFixture />
}
