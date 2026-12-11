import Script from 'next/script'

// GA4 (#1044): gtag.js only, no GTM container. Enhanced measurement records
// client-side route changes (history events), so one include in the root
// layout covers the app router. An empty NEXT_PUBLIC_GA_MEASUREMENT_ID turns
// it off for local/dev.
const DEFAULT_GA_ID = 'G-ET5SS01FFF'

export function gaMeasurementId(env: string | undefined = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID): string {
  return (env === undefined ? DEFAULT_GA_ID : env).trim()
}

export default function GoogleAnalytics() {
  const id = gaMeasurementId()
  if (!/^G-[A-Z0-9]+$/.test(id)) return null
  return (
    <>
      <Script src={`https://www.googletagmanager.com/gtag/js?id=${id}`} strategy="afterInteractive" />
      <Script id="ga4-init" strategy="afterInteractive">
        {`window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('js', new Date());
gtag('config', '${id}');`}
      </Script>
    </>
  )
}
