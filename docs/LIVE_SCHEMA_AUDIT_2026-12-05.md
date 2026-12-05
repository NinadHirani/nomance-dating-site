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
- Leaked-password protection and the RLS performance rewrite are dashboard/owner steps (see phase8 section 4).

## What was NOT done (by rule)

- No SQL was run or applied anywhere, production included.
- No production env values touched; no secrets read or printed.
- All testing ran locally against the mock E2E config; nothing here claims live auth or the live database works.
