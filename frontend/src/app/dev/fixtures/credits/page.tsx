import { notFound } from 'next/navigation'
import { CreditsFixture } from './credits-fixture'

// Dev-only fixture: the Settings donation-credits rows with a fake machine, for screenshots. 404 in production builds.
export default function CreditsFixturePage() {
  if (process.env.NODE_ENV === 'production') notFound()
  return <CreditsFixture />
}
