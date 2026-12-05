# NoMance production migration runbook (owner review only)

Prepared 5 Dec 2026 from the live-schema audit (project `ngftjzquzmsfjjbwnuts`, ChatGPT-audited) and the branch review. NOTHING in this file runs without the owner's explicit approval. Strict zero cost: no branches, no paid resources, no plan changes. All steps are run by the owner in the Supabase SQL editor (the assistant has no Supabase dashboard access) or are marked owner-dashboard steps.

## Step 0: preconditions (owner, before any SQL)

1. Backup: the free tier has no automated backups. Export a schema+data dump (dashboard Database > Backups, or `pg_dump` via the connection string) before phase3. phase3's column drop is irreversible without a backup.
2. Dashboard: enable leaked-password protection (Security lint finding).
3. Env check (5 Dec evidence): the production JS bundle references `ngftjzquzmsfjjbwnuts.supabase.co` as the runtime Supabase URL (plus the known hardcoded `slelguoygbfzlpylpxfs` logo asset). Project lpba has the Supabase URL + anon + service role configured for production AND preview; project zo6g has only the anon key in prod/preview scope (its preview /api/notifications returns 503 for exactly this reason, while the lpba preview returns the expected 401). lpba is therefore the only production/preview candidate. Confirm in the Vercel dashboard that lpba's `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` belong to `ngftjzquzmsfjjbwnuts` before migrating; env values were not read and must not be changed.

## Step 1: phase1-security-hardening.sql (rerunnable, abort-on-mismatch)

- Preflights 1-4 + 3b + 3c abort the whole script with an actionable message on: duplicate/self matches, unexpected storage policies, same-named policies with unexpected definitions (including a rerun-unsafe target policy name), RLS disabled on a target table, or objects off the assumed upload layout. Absent `notifications`/`quality_score_log` tables are skipped with a NOTICE.
- Before running, capture a read-only reference snapshot:
  `select schemaname, tablename, policyname, cmd, roles, qual, with_check from pg_policies where schemaname in ('public','storage');`
- Rollback: the script only adds/renames policies and adds CHECK constraints; nothing destructive. A full revert is: drop the created policies/constraints (names listed in the file).

## Step 2: phase3 (events rename; the one destructive step)

- Renames `events.host_id` to `created_by`, rows preserved, matching what the app code expects everywhere (`src/` uses `created_by`; `host_id` appears nowhere).
- The final `host_id` column drop only runs behind `set_config('app.phase3_drop_host_id','true')`.
- ROLLBACK LIMIT: once the column is dropped, restoring it needs the Step 0 backup. Without a backup, do not run the drop.
- Ordering constraint: event creation and joins on the deployed app FAIL against the current live schema (host_id only) until this phase runs. Expect events to be broken until after Step 2.

## Steps 3-5: phase4, phase6, phase7

- Run in order. phase6's preflight 0a aborts if `events.created_by` is missing (i.e. phase3 skipped). phase4/phase7 touch neither notifications nor quality_score_log.

## Step 6: phase8 v3 (functions; rerunnable, guarded)

- Preflight 3a (read-only, aborts before any change) verifies the exact signatures (`handle_new_user()` zero-arg, `increment_likes_count(uuid)`), the SECURITY attributes (DEFINER / INVOKER), that both bodies still target `public.profiles` / `public.posts` schema-qualified, and that the auth trigger `on_auth_user_created` exists. Both live bodies were verified schema-qualified by direct inspection on 5 Dec 2026, so the empty search_path is body-safe.
- Then applies: REVOKEs (client EXECUTE off `handle_new_user()`; anon/public EXECUTE off `increment_likes_count(uuid)`, authenticated kept because the app calls that RPC signed-in; safe for the signup trigger, which checks EXECUTE at trigger creation) AND the search_path pins (`ALTER FUNCTION ... SET search_path = ''` for both). If the live definitions drift from the audit, the file aborts and changes nothing.
- Rollback: re-GRANT the revoked EXECUTE and `ALTER FUNCTION ... SET search_path = public` (for handle_new_user) / unset (statement shapes included in phase8 sections 4 and 3b).

## Step 7: verification after migration

- phase8's read-only verification queries (sections 4).
- App smoke: sign up a fresh account (tests `handle_new_user` trigger), upload a post image (storage policy), like a post (`increment_likes_count`), open the notifications page (real table now exists), create/join an event.

## Known blockers (assistant side)

- No Supabase dashboard access for the assistant: sign-in is blocked on this side; no saved login. The owner runs all SQL. The function-definition gap from round 2 is CLOSED (direct live inspection 5 Dec ~11:25 IST, see the audit doc round 4), but the full 13-table list and live RLS state are still only from the owner's/ChatGPT's audit of 5 Dec, not re-verified by the assistant.
- PR preview URL is behind Vercel Deployment Protection (SSO login redirect), so preview smoke checks need the owner's browser. Production is public and was smoke-checked (see below).
- Merge to main and any production deploy need the owner's explicit yes. No SQL, env, or secret changes were made.

## Production smoke evidence (safe GETs, 5 Dec ~11:20 IST)

- `GET /` 200 (Nomance app renders); `GET /auth` 200
- `GET /api/notifications` 401 unauthenticated (auth-gated, no data leak)
- `GET /api/quality-score` 200 (informational endpoint only; the real action is authenticated POST)
- `GET /api/coach` 405 (POST-only)
- `GET /health` on `ngftjzquzmsfjjbwnuts.supabase.co` and `slelguoygbfzlpylpxfs.supabase.co`: 401 responding (both projects up, API key required as expected)
- Preview comparison (5 Dec): the lpba preview `/api/notifications` returns the expected 401 unauthenticated; the zo6g preview returns 503 because its env lacks a Supabase URL in that scope. Both project roots return HTTP 200; `/api/quality-score` GET 200. lpba is the only production/preview candidate.

## Mocked vs live (explicit)

All unit tests and both Playwright E2E suites (demo + mocked) run against a MOCKED Supabase client. Nothing above proves live authenticated behavior end to end; the only live checks performed were unauthenticated HTTP GETs and static bundle reads, none of which touched data.
