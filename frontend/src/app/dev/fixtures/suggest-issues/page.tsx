import { notFound } from 'next/navigation'
import { SuggestFixture } from './suggest-fixture'

// Dev-only fixture: the Activity row's "Suggest issues" chip with its popover open, for screenshots. 404 in production builds.
export default function SuggestIssuesFixturePage() {
  if (process.env.NODE_ENV === 'production') notFound()
  return <SuggestFixture />
}
