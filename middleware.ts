import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

// Phase 6 / D9: verification-timeout budget. Exported so tests can exercise
// the unknown-outcome path without waiting 3 real seconds.
export const AUTH_TIMEOUT_MS = 3000

export async function middleware(request: NextRequest) {
    let supabaseResponse = NextResponse.next({ request })

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || ''
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''
    const isPlaceholder = !supabaseUrl || 
      !supabaseAnonKey || 
      supabaseUrl.includes('placeholder') || 
      supabaseAnonKey.includes('YOUR_ANON_KEY') || 
      supabaseAnonKey === 'placeholder-key'

    const isAuthPage = request.nextUrl.pathname.startsWith('/auth')
    const isPublicAsset = request.nextUrl.pathname.match(/\.(svg|png|jpg|jpeg|gif|webp|ico)$/)
    const isGuestMode = request.cookies.get('nomance_guest_mode')?.value === 'true'

    // If in guest mode, placeholder credentials, or no real backend configured, allow access
    if (isGuestMode || isPlaceholder) {
        return supabaseResponse
    }

    const hasAuthCookie = request.cookies.getAll().some(c => c.name.startsWith('sb-'))
    if (!hasAuthCookie) {
        if (!isAuthPage && !isPublicAsset) {
            const url = request.nextUrl.clone()
            url.pathname = '/auth'
            return NextResponse.redirect(url)
        }
        return supabaseResponse
    }

    try {
        const supabase = createServerClient(
            supabaseUrl,
            supabaseAnonKey,
            {
                cookies: {
                    getAll() {
                        return request.cookies.getAll()
                    },
                    setAll(cookiesToSet) {
                        cookiesToSet.forEach(({ name, value }) =>
                            request.cookies.set(name, value)
                        )
                        supabaseResponse = NextResponse.next({ request })
                        cookiesToSet.forEach(({ name, value, options }) =>
                            supabaseResponse.cookies.set(name, value, options)
                        )
                    },
                },
            }
        )

        // Session verification with a timeout so a slow edge never hangs page
        // rendering. OUTCOME TAXONOMY (Phase 6 / D9 fix - no fail-open):
        //   verified        -> getUser() returned a user: render normally
        //                      (signed-in users are bounced off /auth).
        //   unauthenticated -> no sb-* cookie, or getUser() RESOLVED with an
        //                      error or no user (malformed, expired, revoked
        //                      session): redirect to /auth. Fail-closed.
        //   unknown         -> verification TIMED OUT or the check THREW:
        //                      also fail-closed (redirect to /auth with an
        //                      explicit verification error). The previous
        //                      behavior ("error -> allowing page render") was
        //                      the D9 fail-open: a broken session cookie or a
        //                      Supabase outage silently rendered protected
        //                      pages on the strength of client-side re-checks
        //                      that happen only after render.
        // Guest mode and placeholder/no Supabase config pass through by
        // design BEFORE this point; that pass-through is unchanged.
        const getUserPromise = supabase.auth.getUser()
        const timeoutPromise = new Promise<{ data: { user: null }; error: Error }>((resolve) =>
            setTimeout(
                () => resolve({ data: { user: null }, error: new Error('Session verification timed out') }),
                AUTH_TIMEOUT_MS
            )
        )
        const outcome = await Promise.race([
            getUserPromise.then((r) => ({ kind: 'resolved' as const, result: r })),
            timeoutPromise.then((r) => ({ kind: 'timeout' as const, result: r })),
        ])

        const user = outcome.kind === 'resolved' ? outcome.result.data.user : null

        if (!user) {
            if (!isAuthPage && !isPublicAsset) {
                const url = request.nextUrl.clone()
                url.pathname = '/auth'
                // Distinguish "no session" from "session could not be
                // verified" so the sign-in page can show an honest message.
                url.searchParams.set(
                    'error',
                    outcome.kind === 'timeout'
                        ? 'Session could not be verified in time. Please sign in again.'
                        : 'Session is invalid or expired. Please sign in again.'
                )
                return NextResponse.redirect(url)
            }
            return supabaseResponse
        }

        if (isAuthPage) {
            const url = request.nextUrl.clone()
            url.pathname = '/social'
            return NextResponse.redirect(url)
        }
    } catch (error) {
        // Unknown outcome (thrown while constructing the client or checking
        // the session): fail CLOSED, never render a protected page on an
        // unverified session.
        console.warn('Supabase auth middleware could not verify the session; redirecting to sign-in:', error)
        if (!isAuthPage && !isPublicAsset) {
            const url = request.nextUrl.clone()
            url.pathname = '/auth'
            url.searchParams.set('error', 'Session could not be verified. Please sign in again.')
            return NextResponse.redirect(url)
        }
        return supabaseResponse
    }

    return supabaseResponse
}

export const config = {
    matcher: [
        '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
    ],
}