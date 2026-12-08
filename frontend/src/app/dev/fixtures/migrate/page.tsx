import { notFound } from 'next/navigation'
import MigrateOrg from '@/components/MigrateOrg'

// Dev-only fixture: the admin Migrate org stepper without an admin login, for screenshots. 404 in production builds.
export default function MigrateFixturePage() {
  if (process.env.NODE_ENV === 'production') notFound()
  return (
    <main className="min-h-screen bg-[var(--background)] text-[var(--text-primary)] px-4 py-8">
      <div className="max-w-3xl mx-auto"><MigrateOrg /></div>
    </main>
  )
}
