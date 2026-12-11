'use client'

import { useEffect } from 'react'
import Script from 'next/script'
import { usePathname } from 'next/navigation'
import { scrubLocation, scrubReferrer } from '@/lib/ga-scrub'
import { SITE_NAME } from '@/lib/document-title'

// GA4 (#1044): gtag.js only, no GTM container. The config (and with it each
// page_view) is sent from the effect below on every pathname change, with
// page_location/page_referrer/page_title scrubbed (lib/ga-scrub.ts): no query
// string, hash, ids or titles reach Google. This holds only with the GA stream's
// enhanced measurement "Page changes based on browser history events" OFF: that
// listener sends its own page_view with the raw URL on push/replaceState. An empty
// NEXT_PUBLIC_GA_MEASUREMENT_ID turns it off for local/dev.
const DEFAULT_GA_ID = 'G-ET5SS01FFF'

export function gaMeasurementId(env: string | undefined = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID): string {
  return (env === undefined ? DEFAULT_GA_ID : env).trim()
}

declare global {
  interface Window { dataLayer?: unknown[]; gtag?: (...args: unknown[]) => void }
}

let lastLocation = ''

export default function GoogleAnalytics() {
  const id = gaMeasurementId()
  const valid = /^G-[A-Z0-9]+$/.test(id)
  const pathname = usePathname()

  useEffect(() => {
    if (!valid) return
    window.dataLayer = window.dataLayer || []
    if (!window.gtag) {
      // gtag.js reads Arguments objects from the dataLayer, not arrays.
      window.gtag = function gtag() { window.dataLayer!.push(arguments) } // eslint-disable-line prefer-rest-params
      window.gtag('js', new Date())
    }
    const origin = window.location.origin
    const pageLocation = scrubLocation(origin, pathname || window.location.pathname)
    if (pageLocation === lastLocation) return
    const pageReferrer = lastLocation || scrubReferrer(document.referrer, origin)
    lastLocation = pageLocation
    window.gtag('config', id, {
      page_location: pageLocation,
      page_referrer: pageReferrer,
      page_title: SITE_NAME,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
    })
  }, [id, valid, pathname])

  if (!valid) return null
  return <Script src={`https://www.googletagmanager.com/gtag/js?id=${id}`} strategy="afterInteractive" />
}
