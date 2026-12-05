# Live-schema audit: repo vs deployed reality (5 Dec 2026)

Sources: the owner's ChatGPT audit of live Supabase project `ngftjzquzmsfjjbwnuts` (state ACTIVE_HEALTHY), plus a read-only repo/deployment review by Fo. No SQL was run against any database for this work; everything below ships as reviewed files on this branch.

## What the live database actually looks like

- 13 public tables, RLS enabled on all, estimated rows 0 (fresh/empty)
- `events` has `host_id`; there is no `created_by` column
- `notifications` and `quality_score_log` DO NOT exist
- No public triggers
- `handle_new_user()` is SECURITY DEFINER and executable by anon + authenticated
- `increment_likes_count` has a mutable search_path
- Security lint: leaked-password protection disabled; RLS performance warnings
- No migration history recorded (the phase migrations have never run here)

## Exact mismatches found and what was fixed (this branch)

1. phase1-security-hardening.sql could not run as written
   - Preflight 3b cast `oid = 'public.notifications'::regclass`, which is a hard error on a database without the table.
   - Section 2 issued DROP/CREATE POLICY against `public.notifications` and `public.quality_score_log`, hard errors when absent.
   - Fix: both guarded with `to_regclass`; absent tables are skipped with a NOTICE and everything else still applies.

2. phase6-events-capacity.sql assumed the post-phase3 contract
   - References `events.created_by`, which the live schema does not have (host_id only). Running it before phase3 would fail mid-way.
   - Fix: a new preflight aborts with a pointer to run phase3 first, and is a safe no-op otherwise.

3. Function hardening had no home in the phase files
   - `handle_new_user` EXECUTE for anon/authenticated and the `increment_likes_count` mutable search_path were not addressed anywhere.
   - Fix: new `migration/phase8-live-schema-hardening.sql` (owner-gated, rerunnable, signature-guarded) revokes the client grants and pins search_path, with read-only verification queries and the dashboard-only findings documented.

4. App routes hard-failed against the missing tables
   - GET /api/notifications threw a 500 for authenticated users (table absent); POST /api/notifications likewise.
   - POST /api/quality-score's log insert hit a missing table after the profile update already succeeded.
   - Fix: Postgres 42P01 (undefined_table) is now handled deliberately. GET returns an empty list, POST /api/notifications returns a clear 503, and the quality-score log entry is skipped with a warning instead of failing the request. No demo-profile substitution anywhere; this only affects real authenticated flows.

5. Coherence kept intact
   - phase3 already handles the live shape correctly: host_id-only -> rename to created_by (rows preserved); the destructive host_id drop stays behind the owner's `set_config('app.phase3_drop_host_id','true')` gate.
   - phase4 and phase7 reference neither notifications nor quality_score_log; no changes needed.
   - Migration order remains phase1 -> phase3 -> phase4 -> phase6 -> phase7; phase8 is independent (functions only) and can run before or after.

## Noted, not changed (owner decisions)

- The deployed page loads its logo from `slelguoygbfzlpylpxfs.supabase.co`, hardcoded in src/app/auth/page.tsx, src/components/header.tsx, src/components/footer.tsx and src/components/loading-screen.tsx. That is a DIFFERENT Supabase project ref from the audited `ngftjzquzmsfjjbwnuts`. It is only a logo asset URL today, but it is a hardcoded cross-project dependency worth replacing with a bundled asset later.
- Which project the deployed Vercel env actually points at cannot be read from outside (env values are injected at build time); the owner should confirm `NEXT_PUBLIC_SUPABASE_URL` matches `ngftjzquzmsfjjbwnuts` in the Vercel dashboard.
- nomance.me is expired per the owner; Vercel URLs only. No domain or production env changes were made.
- Leaked-password protection and the RLS performance rewrite are dashboard/owner steps (see phase8 section 5).

## What was NOT done (by rule)

- No SQL was run or applied anywhere, production included.
- No production env values touched; no secrets read or printed.
- All testing ran locally against the mock E2E config; nothing here claims live auth or the live database works.

## Round 2 (5 Dec 2026, ChatGPT review of PR head 12ffa5e)

1. PATCH /api/notifications still queried the missing table without a 42P01 guard
   - mark_all and notification_ids both returned a raw 500 on the audited live schema.
   - Fix: both error paths now report the same clear 503 as POST ("Notifications storage is not provisioned on this project yet"); nothing is claimed read when the table does not exist.
   - Tests: new tests/notifications-route.test.ts pins all of it: GET empty-list degradation, GET success path, POST 503 on 42P01, POST 500 for unrelated errors, PATCH mark_all 503, PATCH notification_ids 503, PATCH success when the table exists.

2. phase8: the search_path pin was too confident
   - The live function bodies cannot be inspected from here (no Supabase access, no migration history), and the repo's own SQL disagreed: complete-schema-update.sql defined increment_likes_count with an UNQUALIFIED `UPDATE posts`, database-setup.sql with a qualified `UPDATE public.posts`. Applying ALTER FUNCTION ... SET search_path = '' to an unqualified body breaks the function outright (the `posts` variant would fail with `relation "posts" does not exist` on the next like).
   - phase8 is now v2: it applies only the provably safe grants changes (REVOKE client EXECUTE on handle_new_user; REVOKE anon/public EXECUTE on increment_likes_count, keeping authenticated because the app calls that RPC as the signed-in user in src/app/social/page.tsx), and hands both search_path pins to the owner with a read-only pg_get_functiondef review procedure (section 3). The REVOKE is safe for the signup trigger: PostgreSQL checks EXECUTE on a trigger function when the trigger is CREATED, not on every firing.
   - Repo definitions aligned in the same PR: complete-schema-update.sql's increment_likes_count is now public.-qualified with SET search_path = ''; database-setup.sql pins search_path = '' on both functions. Fresh setups are born safe; the live bodies still need the owner's one-query check before pinning.

3. phase1 recheck: no unguarded notifications/quality_score_log references remain
   - Every remaining reference is either a pg_policies catalog query (safe on absent tables) or inside the to_regclass-guarded sections.

## Round-2 test results (local)

- lint: 0 errors (84 pre-existing warnings)
- `tsc --noEmit`: clean
- unit: 12 files / 96 tests passed (89 prior + 7 new notifications-route tests)
- `next build`: success
- Playwright E2E: still not runnable locally (headless browser system libraries missing, no root); CI runs both suites on this branch and is the E2E gate.

## Round 3 (5 Dec 2026, rerun-safety review of phase1)

- Finding: the guarded notifications/quality_score_log policy swap dropped the legacy "System can insert ..." names and CREATEd "Service role can insert ..." unconditionally. On a rerun after a prior/partial application, the CREATE would fail with a duplicate policy name.
- Fix: a new preflight 3c aborts when an existing target-named policy does not match the exact intended shape (INSERT, service_role only, WITH CHECK (true)); a matching target policy is PRESERVED (no drop/recreate churn) and the CREATE runs only when the name is absent. The legacy name is still dropped whenever present (that one is the client-writable policy). Absent tables still skip cleanly via to_regclass, no RLS is weakened, and the file remains rerunnable end to end.
- New static test tests/migration-guards.test.ts pins the invariants: both target policies are created only under an absent-name guard, preflight 3c exists and checks the exact shape, the to_regclass absent-table skips are intact, and phase8's search_path pins remain commented out (owner-reviewed only).
- Round-3 test results (local): lint 0 errors (84 pre-existing warnings), tsc clean, unit 13 files / 102 tests (96 prior + 6 new static assertions), next build success. Playwright E2E remains CI-gated (the sandbox lacks the browser libraries); CI runs both suites on this branch.

## Round 4 (5 Dec 2026, direct live function inspection + env metadata)

1. Live functions verified directly (read-only, owner-side inspection ~11:25 IST):
   - `public.handle_new_user()`: SECURITY DEFINER; body inserts only INTO public.profiles (schema-qualified); proconfig search_path=public; EXECUTE granted to PUBLIC, anon, authenticated, service_role. The auth.users AFTER INSERT trigger `on_auth_user_created` exists and executes it.
   - `public.increment_likes_count(uuid)`: SECURITY INVOKER; body only UPDATE public.posts (schema-qualified); proconfig null; same ACLs.
   - Conclusion: both live bodies are fully schema-qualified, so an empty search_path is body-safe for both. The v2 concern (an unqualified `UPDATE posts` variant possibly live) is resolved: the live body is the qualified one.

2. phase8 v3 (this round):
   - New preflight 3a (read-only, ABORTS before any change): verifies the EXACT signatures (handle_new_user() with zero args; increment_likes_count(uuid)), the SECURITY attributes (DEFINER / INVOKER), that the bodies still target public.profiles / public.posts (schema-qualified, unqualified inserts rejected), and that the auth trigger on_auth_user_created exists. If the live definitions drift from the audited state, the file aborts with an actionable message and changes nothing.
   - The search_path pins are now APPLIED by the file (`ALTER FUNCTION ... SET search_path = ''` for both), only after preflight 3a passes. REVOKEs unchanged: client EXECUTE off handle_new_user (trigger keeps working: EXECUTE is checked at trigger creation); anon/public EXECUTE off increment_likes_count, authenticated kept (the app calls that RPC signed-in).
   - Static tests updated: tests/migration-guards.test.ts now has 7 cases, including preflight-3a assertions (exact-signature checks, body-qualification checks, trigger check) and "pins appear only AFTER the guarded preflight".

3. Vercel env metadata (owner-provided; values NOT inspected and NOT changed):
   - Project lpba (orchids-nomance-platform-design-lpb..., the public production root): NEXT_PUBLIC_SUPABASE_URL + anon key + service-role configured for production AND preview.
   - Project zo6g: only the anon key in production+preview scope; the URL and service role exist in development scope only.
   - Behavioral confirmation: the zo6g preview returns 503 from /api/notifications (its env lacks a Supabase URL in that scope), while the lpba preview returns the expected 401 unauthenticated. Both project roots return HTTP 200; /api/quality-score GET 200.
   - Conclusion: lpba is the only production/preview candidate. The exact Supabase URL the env points at remains unverified because the values are sensitive and were not read; no env values were changed.
