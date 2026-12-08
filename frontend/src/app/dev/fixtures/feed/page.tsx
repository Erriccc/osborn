import { notFound } from 'next/navigation'
import { FeedFixture } from './feed-fixture'

// Dev-only fixture: the Settings feed rows with a fake machine and stored subscription, for screenshots. 404 in production builds.
export default function FeedFixturePage() {
  if (process.env.NODE_ENV === 'production') notFound()
  return <FeedFixture />
}
