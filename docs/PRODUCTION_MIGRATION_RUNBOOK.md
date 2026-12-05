# NoMance production migration runbook (owner review only)

Prepared 5 Dec 2026 from the live-schema audit (project `ngftjzquzmsfjjbwnuts`, ChatGPT-audited) and the branch review. NOTHING in this file runs without the owner's explicit approval. Strict zero cost: no branches, no paid resources, no plan changes. All steps are run by the owner in the Supabase SQL editor (the assistant has no Supabase dashboard access) or are marked owner-dashboard steps.

## Step 0: preconditions (owner, before any SQL)

1. Backup: the free tier has no automated backups. Export a schema+data dump (dashboard Database > Backups, or `pg_dump` via the connection string) before phase3. phase3's column drop is irreversible without a backup.
2. Dashboard: enable leaked-password protection (Security lint finding).
3. Env check: the production JS bundle on 5 Dec references `ngftjzquzmsfjjbwnuts.supabase.co` as the runtime Supabase URL (plus the known hardcoded `slelguoygbfzlpylpxfs` logo asset), so the deployed app already targets the audited project. Confirm in the Vercel dashboard that `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` belong to `ngftjzquzmsfjjbwnuts` before migrating (env values are not readable from outside).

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

## Step 6: phase8 (functions; rerunnable, signature-guarded)

- Applies only the REVOKEs (client EXECUTE off `handle_new_user()`; anon/public EXECUTE off `increment_likes_count(uuid)`, authenticated kept because the app calls that RPC signed-in). Safe for the signup trigger (EXECUTE is checked at trigger creation, not per firing).
- Owner-only afterwards: run phase8 section 3's read-only `pg_get_functiondef` review. Apply the commented `search_path` pins ONLY if both live bodies are public.-qualified; the repo SQL already is (aligned this branch). A wrong pin on an unqualified body breaks the function outright.
- Rollback: re-GRANT the revoked EXECUTE (statement shapes included in phase8 section 4).

## Step 7: verification after migration

- phase8's read-only verification queries (sections 2/3).
- App smoke: sign up a fresh account (tests `handle_new_user` trigger), upload a post image (storage policy), like a post (`increment_likes_count`), open the notifications page (real table now exists), create/join an event.

## Known blockers (assistant side)

- No Supabase dashboard access: sign-in is blocked on this side; no saved login. The owner runs all SQL, or grants read access for future audits. The full 13-table list and live RLS state cannot be re-verified from here; the audit figures above are from the owner's ChatGPT audit of 5 Dec.
- PR preview URL is behind Vercel Deployment Protection (SSO login redirect), so preview smoke checks need the owner's browser. Production is public and was smoke-checked (see below).
- Merge to main and any production deploy need the owner's explicit yes. No SQL, env, or secret changes were made.

## Production smoke evidence (safe GETs, 5 Dec ~11:20 IST)

- `GET /` 200 (Nomance app renders); `GET /auth` 200
- `GET /api/notifications` 401 unauthenticated (auth-gated, no data leak)
- `GET /api/quality-score` 200 (informational endpoint only; the real action is authenticated POST)
- `GET /api/coach` 405 (POST-only)
- `GET /health` on `ngftjzquzmsfjjbwnuts.supabase.co` and `slelguoygbfzlpylpxfs.supabase.co`: 401 responding (both projects up, API key required as expected)

## Mocked vs live (explicit)

All unit tests and both Playwright E2E suites (demo + mocked) run against a MOCKED Supabase client. Nothing above proves live authenticated behavior end to end; the only live checks performed were unauthenticated HTTP GETs and static bundle reads, none of which touched data.
