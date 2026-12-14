'use client'

import { useEffect, useState } from 'react'
import Script from 'next/script'
import { usePathname } from 'next/navigation'
import { scrubLocation, scrubReferrer } from '@/lib/ga-scrub'
import { SITE_NAME } from '@/lib/document-title'

// GA4 (#1044): gtag.js only, no GTM container. An explicit page_view event (the
// config's automatic one is off, #1049) is sent from the effect below on every
// pathname change, with
// page_location/page_referrer/page_title scrubbed (lib/ga-scrub.ts) and also
// 'set' first so every later automatic event (scroll, user_engagement, ...) uses
// them instead of the live URL (?session=) and document.title (session title):
// no query string, hash, ids or titles reach Google.
// This guarantee depends on the GA stream's enhanced measurement settings. All of
// these must be OFF:
//   - "Page changes based on browser history events": sends its own page_view
//     with the raw URL on push/replaceState.
//   - "Outbound clicks": sends the full link_url (e.g. the x.com intent link
//     carrying key-moment text, note attachment URLs).
//   - "File downloads": sends the file URL.
//   - "Form interactions": sends form ids/names/destinations.
//   - Google tag settings (the stream's "Configure your tag settings"): a second
//     destination or automatic event set there fires its own page_view and
//     form_start from the live URL (#1085: gtm fragment za208). Remove it.
// The stream's "Data redaction" (query parameters, emails) is an optional second
// layer, not a substitute. An empty NEXT_PUBLIC_GA_MEASUREMENT_ID turns the tag
// off. When it is unset, the default production id is used only on the
// production hosts, so local dev and self-hosted copies never report to it. An
// explicitly set id applies on any host. /meeting-canvas (the Recall bot page)
// never loads the tag.
const DEFAULT_GA_ID = 'G-ET5SS01FFF'
const PROD_HOSTS = ['voice-native.com', 'www.voice-native.com']
const EXCLUDED_PATH = /^\/meeting-canvas(\/|$)/

function gaMeasurementId(env: string | undefined = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID): string {
  return (env === undefined ? DEFAULT_GA_ID : env).trim()
}

declare global {
  interface Window { dataLayer?: unknown[]; gtag?: (...args: unknown[]) => void }
}

let lastLocation = ''
let configured = false

export default function GoogleAnalytics() {
  const id = gaMeasurementId()
  const valid = /^G-[A-Z0-9]+$/.test(id)
  const pathname = usePathname()
  // Host/path checks need window, so the Script renders only after mount.
  const [load, setLoad] = useState(false)

  useEffect(() => {
    if (!valid) return
    const hostAllowed = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID !== undefined
      || PROD_HOSTS.includes(window.location.hostname)
    if (!hostAllowed || EXCLUDED_PATH.test(pathname || window.location.pathname)) return
    setLoad(true)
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
    const page = { page_location: pageLocation, page_referrer: pageReferrer, page_title: SITE_NAME }
    // One config per page load, queued before gtag.js loads, with the automatic
    // page_view off: gtag.js builds that hit from the live location/document.title/
    // document.referrer, ignoring the scrubbed values (#1049, #1070). Later
    // navigations only 'set' the scrubbed fields and send the explicit event.
    // 'set' goes first so a destination the Google tag adds from its own remote
    // settings reads the scrubbed fields too, not the live URL and title.
    window.gtag('set', page)
    if (!configured) {
      configured = true
      window.gtag('config', id, {
        ...page,
        send_page_view: false,
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
      })
    }
    window.gtag('event', 'page_view', page)
  }, [id, valid, pathname])

  if (!load) return null
  return <Script src={`https://www.googletagmanager.com/gtag/js?id=${id}`} strategy="afterInteractive" />
}
