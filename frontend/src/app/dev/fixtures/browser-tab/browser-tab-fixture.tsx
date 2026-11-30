'use client'

import { useEffect, useState } from 'react'
import { LogsDrawer } from '@/components/LogsDrawer'

export function BrowserTabFixture() {
  const [open, setOpen] = useState(0)
  useEffect(() => { setOpen(1) }, [])
  return (
    <div className="min-h-screen bg-gray-950">
      <LogsDrawer messages={[]} requestOpen={open} requestTab="browser" />
    </div>
  )
}
