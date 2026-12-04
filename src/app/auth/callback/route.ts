import { NextResponse } from 'next/server'
import { createSupabaseServer } from '@/lib/supabase-server'
import { resolveNextUrl } from '@/lib/next-redirect'

// Phase 6 (OAuth account-setup robustness):
//  - The username candidate is sanitized, and taken names fall back to
//    deterministic alternates (base-<short user id>, then -2..-5). The DB's
//    UNIQUE constraint on profiles.username stays the last word: a unique
//    violation (23505) tries the next candidate.
//  - Profile creation failures are no longer swallowed. The session is
//    already valid at that point, so the user keeps it and lands on
//    /onboarding with a profile_error parameter they can see and act on
//    (complete the profile there), instead of silently missing profile data.
//  - The `next` redirect target is normalized through URL parsing and only
//    same-origin relative paths are honoured (open-redirect guard); anything
//    else falls back to /social.

function sanitizeUsername(raw: string | null | undefined): string | null {
  if (!raw) return null
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 30)
  return cleaned || null
}

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get('code')
  // if "next" is in param, use it as the redirect URL
  const next = searchParams.get('next') ?? '/social'

  if (code) {
    const supabase = await createSupabaseServer()
    const { data, error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error && data?.user) {
      try {
        const { data: existingProfile } = await supabase
          .from('profiles')
          .select('id')
          .eq('id', data.user.id)
          .maybeSingle()

        if (!existingProfile) {
          const base = sanitizeUsername(
            data.user.user_metadata?.user_name ||
              data.user.user_metadata?.preferred_username ||
              data.user.email?.split('@')[0] ||
              null
          )
          const shortId = data.user.id.replace(/-/g, '').slice(0, 6)
          const candidates = Array.from(
            new Set([
              ...(base ? [base] : []),
              ...(base ? [`${base}-${shortId}`] : []),
              ...(base ? [2, 3, 4, 5].map((n) => `${base}-${n}`) : []),
              `user-${shortId}`,
            ])
          )

          let inserted = false
          let lastInsertError: { code?: string; message?: string } | null = null
          for (const username of candidates) {
            const { data: taken } = await supabase
              .from('profiles')
              .select('id')
              .eq('username', username)
              .maybeSingle()
            if (taken) continue

            const { error: insertErr } = await supabase.from('profiles').insert({
              id: data.user.id,
              full_name:
                data.user.user_metadata?.full_name ||
                data.user.email?.split('@')[0] ||
                'Nomance Member',
              avatar_url:
                data.user.user_metadata?.avatar_url ||
                data.user.user_metadata?.picture ||
                null,
              username,
              quality_score: 100,
              profile_strength: 80,
              mood: 'vibing',
            })
            if (!insertErr) {
              inserted = true
              break
            }
            lastInsertError = insertErr as { code?: string; message?: string }
            // Only a username collision is recoverable by retrying; anything
            // else would fail identically for every candidate.
            if (lastInsertError.code !== '23505') break
          }

          if (!inserted) {
            const detail =
              lastInsertError?.message || 'profile row could not be created'
            console.warn('Profile auto-creation failed after retries:', detail)
            const url = new URL('/onboarding', origin)
            url.searchParams.set(
              'profile_error',
              'We signed you in, but setting up your profile did not complete. Please finish your profile below.'
            )
            return NextResponse.redirect(url.toString())
          }
        }
      } catch (profileErr) {
        console.warn('Profile auto-creation error:', profileErr)
        const url = new URL('/onboarding', origin)
        url.searchParams.set(
          'profile_error',
          'We signed you in, but setting up your profile did not complete. Please finish your profile below.'
        )
        return NextResponse.redirect(url.toString())
      }

      return NextResponse.redirect(new URL(resolveNextUrl(next, origin), origin).toString())
    }
  }

  // return the user to an error page with instructions
  return NextResponse.redirect(`${origin}/auth?error=Could not authenticate user`)
}
