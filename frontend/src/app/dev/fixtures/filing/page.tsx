import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { FilingFixture } from './filing-fixture'

// Dev-only fixture: the Settings per-project filing rows with a fake machine, for screenshots. 404 in production builds.
export default function FilingFixturePage() {
  if (process.env.NODE_ENV === 'production') notFound()
  return <Suspense><FilingFixture /></Suspense>
}
