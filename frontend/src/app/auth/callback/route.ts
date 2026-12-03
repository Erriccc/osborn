import { NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { cookies, headers } from 'next/headers'
// Redirecting to the internal container URL would drop the user on a broken page.
import { getPublicOrigin } from '@/lib/public-origin'
import { sameSitePath } from '@/lib/signin-href'
import { loginErrorPath } from '@/lib/github-signin'

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const code = searchParams.get('code')
  const h = await headers()
  const origin = getPublicOrigin(request, h)
  // Same-site paths only: a raw `next` glued onto the origin can leave the site.
  const next = sameSitePath(searchParams.get('next'), origin, '/')

  if (code) {
    const cookieStore = await cookies()
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return cookieStore.getAll()
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          },
        },
      }
    )

    const { error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`)
    }
  }

  // Auth error (GitHub denied, no email, expired code): back to /login with a message, keeping `next`.
  const rawNext = searchParams.get('next')
  return NextResponse.redirect(`${origin}${loginErrorPath(searchParams.get('error') ?? 'auth', searchParams.get('error_description'), rawNext && next !== '/' ? next : null)}`)
}
