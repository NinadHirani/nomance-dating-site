# Production checklist (owner gates)

Status as of 4 Dec 2026, 11:40 PM IST: branch `feat/production-readiness-phase1`
(PR #1, head `3286353`), CI green on lint, typecheck, unit tests, and build
(runs 47393580272 push / 47393586836 PR). Playwright E2E is NOT in GitHub CI:
the saved fine-grained PAT still lacks Workflows read/write (probe re-confirmed
at 11:35 PM IST), so the e2e job stays committed locally on branch
`e2e-workflow-pending` and unpushed. Everything else on this page remains
owner-gated. Nothing below has been executed: no merge, no deploy, no migration
run against any database. This file is the hand-off; every step needs the owner.

## 1. GitHub credential (unblocks the E2E CI job)

The saved fine-grained PAT lacks Workflows read/write, so GitHub refuses
workflow-file writes on both the contents API and the Git Data API (HTTP 403).
The e2e job sits uncommitted in the working tree of `.github/workflows/ci.yml`.

Either:
- update the token at github.com/settings/personal-access-tokens (add
  Workflows read/write), then commit and push the working-tree change, or
- paste the e2e job from `docs/CI_WORKFLOW.md` into the workflow in GitHub's
  web editor (web edits need no token at all).

Then confirm a Playwright job actually runs on the branch before claiming it
in any status.

## 2. Merge PR #1

Owner review and merge to `main`. History is linear; no force-push was used.

## 3. Vercel environment variables (both projects: `...-design-lpba`, `...-design-zo6g`)

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- optional: `OPENAI_API_KEY` (AI coach off without it)
- optional: `RATE_LIMIT_STORE=supabase` only AFTER migration 5 below

## 4. Supabase migrations (in this order; all idempotent; none run)

1. `migration/phase1-security-hardening.sql`
2. `migration/phase3-schema-alignment.sql` - by default it PRESERVES the
   `events.host_id` column; dropping it is owner-gated behind
   `SELECT set_config('app.phase3_drop_host_id', 'true', false);` in the same
   session, then re-running the file. Skip the flag to keep host_id.
3. `migration/phase4-abuse-prevention.sql`
4. `migration/phase6-events-capacity.sql` - section 0 is a READ-ONLY duplicate
   preflight that raises an actionable exception BEFORE any schema change;
   the file deletes and merges nothing.
5. `migration/phase7-rate-limit-store.sql` - additive only (one table + one
   SECURITY DEFINER function, RLS on with no policies), enables the shared
   rate-limit store when `RATE_LIMIT_STORE=supabase` is set.

## 5. Verification after migrations

- Staging smoke on the Vercel preview: sign-up, onboarding, discovery/match,
  message send and receive across two accounts, read receipts on an open
  conversation, events join/capacity, rooms, notifications, date planner, AI
  coach (if the key is set), settings, blocking/reporting.
- Realtime: two accounts confirm delivery, typing, presence.
- Local real-browser E2E: `npm run e2e` (guest demo + explicitly mocked
  authenticated suites; requires Playwright browsers installed locally).

## 6. Production deploy (only after 4 and 5)

Promote the verified build of `main` on Vercel.
