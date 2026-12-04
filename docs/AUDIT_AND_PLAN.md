# Nomance: Audit + Phased Implementation Plan

Prepared by Fo (2026-12-04). Baseline: main @ e17fb0d ("Make Nomance launch-ready").
Verified locally: `npm run lint` passes (0 errors, 76 warnings), `npm run build` passes
(Next.js 15.5.7, React 19, all 19 routes compile).

## 1. Audit summary

### Architecture
Next.js 15 App Router + React 19 + TypeScript, Tailwind v4, Supabase (Auth/DB/Realtime/Storage).
No test runner installed (no test files, no test script). CI workflow is disabled
(`.github/workflows/nextjs.yml.disabled`).

### Confirmed defects (highest impact first)

**D1. Demo-mode leak in chat (the reported bug).** `src/app/messages/[id]/page.tsx`
treats any match id starting with `m` as a demo conversation
(`matchId.startsWith("m")` in both the demo-detection and send-handler checks), silently
shows fake demo profiles, persists fake chat to localStorage, and simulates a fake
auto-reply ("That sounds wonderful!..."). The supplied URL id `m1111111-...` is a
demo-data id that leaks into real usage. Real match ids are UUIDs.

**D2. Demo fallback for real users on empty data.** `messages/page.tsx`,
`matches/page.tsx`, `social/page.tsx`, `search/page.tsx`, `coach/page.tsx`,
`profile/page.tsx`, `profile/edit/page.tsx`, `notifications/page.tsx` all fall back
to `DEMO_*` fixtures whenever Supabase returns empty or errors, even for fully
authenticated real users. Real users see fake people/posts; matches page even
fabricates a local `demo-match-<timestamp>` "mutual match" row.

**D3. Storage RLS is anonymous-writable.** `migration/consolidated-database-setup.sql`
creates "Anyone can upload posts/stories/profile photos/avatars" policies with no
auth check: any anonymous visitor can upload into all four public buckets. App upload
layouts verified in code: posts bucket stores "posts/<user.id>/...", stories bucket
"stories/<user.id>/...", profile_photos "<user.id>/..."; no code writes to the
avatars bucket. Ownership policies must match these exact layouts (the first hardening
draft assumed user-first paths everywhere and would have broken posts/stories uploads;
fixed in v2 with layout preflight aborts).

**D4. Notifications insert policy is `WITH CHECK (true)`** (also `quality_score_log`),
so any client can write notifications (or score logs) to any user.

**D5. Schema drift across migration files. RESOLVED IN CODE 4 Dec 2026
(`migration/phase3-schema-alignment.sql`, NOT yet run; owner-approval-gated).**
`complete-realtime-setup.sql` defines `events` with `host_id NOT NULL`;
`consolidated-database-setup.sql` defines `events` with nullable `created_by`
(+ `updated_at`). Whichever ran last wins; the app writes `created_by`. Also
conflicting `interest_rooms` shapes (`topic`+`invite_only`+`created_by` vs
`icon`+`is_active`).

**D6. Matches has no unordered-pair uniqueness.** `UNIQUE(user_1, user_2)` allows
A->B and B->A as separate rows; the code papers over it with reverse-match checks.

**D7. No input limits on messages/posts.** `messages.content` and `posts.content`
are unbounded TEXT; the client sends raw content.

**D8. API routes lack rate limiting; /api/coach lacks auth. RESOLVED IN CODE 4 Dec 2026
(Phase 4 + two review rounds; behavior verified against the running app).**
`/api/coach` and the other API routes now require auth for non-guest callers and are
rate limited; the demo path requires the explicit guest cookie. The limiter is
per-instance in-memory (best-effort, documented) with a shared-store swap point ready;
IP identity follows Vercel's documented edge behavior and fails closed elsewhere.

**D9. Middleware trust gap.** With Supabase env present, a request with no `sb-*`
cookie redirects to /auth, but a malformed/expired session cookie falls through to
"allow page render" on error/timeout; page components re-check auth client-side, so
this is defense-in-depth only.

**D10. Guest mode trusts localStorage** (`nomance_guest_mode`, `adminBypass`) and pages
guard demo users only via `id.startsWith("0000")` heuristics, which is fragile.

**D11. Google OAuth callback auto-creates profiles** with username from the email local
part; UNIQUE collisions are swallowed as non-fatal, so the profile row can end up
missing silently.

**D12. No tests, no CI.** Nothing guards regressions.

### Env-dependent items (need Ninad; cannot be done from code)
- Vercel project env vars: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
  `SUPABASE_SERVICE_ROLE_KEY`, optional `OPENAI_API_KEY` (Vercel dashboard, Settings >
  Environment Variables; redeploy after). The current deployment appears to run without
  a live Supabase URL baked into the client bundle (no real supabase.co host found in
  the fetched chunks), consistent with demo mode.
- Supabase dashboard: run the Phase-1 security migration after review; verify the
  events/interest_rooms table shape matches the consolidated file (D5); enable realtime
  publication for messages/notifications/posts if not already on; Google OAuth provider
  + redirect URLs (this deployment's /auth/callback and the production domain) in
  Supabase Auth settings.
- Production DNS/domain (nomance.me) cutover; the separate Vercel domain-configuration
  issue is tracked on its own task.

## 2. Phased plan

**Phase 1: DONE (4 Dec 2026). Chat correctness + demo isolation + security migration draft.**
- Fix D1: demo routing keyed on explicit demo state (guest mode or unconfigured
  Supabase), never on id prefix; UUID validation for match ids; real "conversation
  unavailable" state instead of fake fallbacks; no fake auto-replies or localStorage
  chat persistence outside demo mode.
- Fix D2 for the messages list and the matches-page fabricated mutual match.
- Sanitize + cap message content; set delivered_at on receipt (not on send).
- Add `migration/phase1-security-hardening.sql` covering D3/D4/D6/D7 (running it in
  production requires owner approval): fail-safe and rerunnable. It aborts with an
  actionable exception when duplicate match pairs/self-matches exist, when unexpected
  anonymous INSERT policies exist, or when existing storage objects do not follow the
  app's actual upload layouts (posts: "posts/<uid>/...", stories: "stories/<uid>/...",
  profile_photos: "<uid>/..."); it never deletes or merges data. Duplicate review is a
  separate read-only script, `migration/phase1-match-dedup-review.sql`; remediation is
  a reviewed manual step.
- Acceptance: build + lint green; a real authenticated user opening
  /messages/<demo-id> sees an unavailable state, never demo data; guest mode still
  fully works; no auto-replies outside demo mode.

**Phase 2: DONE (4 Dec 2026). Consistent demo isolation across all pages.**
`src/lib/demo-mode.ts` `isDemoContext()` (unconfigured Supabase or guest mode) is the
single gate; every `startsWith("0000")`/`d`-prefix heuristic and DEMO_* fallback in
authenticated paths is gone (verified by a repo-wide sweep, including catch/error
branches). Real empty/unavailable states for authenticated users; guest mode unchanged.
Still open from this phase's scope: username-uniqueness recovery (D11) and middleware
hardening (D9) land with Phase 6.

**Phase 3: schema alignment + data integrity migration.** DONE (authored 4 Dec 2026,
`migration/phase3-schema-alignment.sql`): resolves D5 by aligning `events` to the app
contract (single `created_by` ownership column; `host_id` renamed or backfilled then
dropped, with the destructive step documented in-file), unions `interest_rooms` shapes,
adds hot-path indexes, enables realtime publication idempotently, and prints a
verification report. Unordered-pair match uniqueness and storage path-ownership policies
were already covered by phase1-security-hardening.sql v2. RUN ONLY WITH OWNER APPROVAL
(the file header documents impact; the only destructive statement is the guarded
host_id drop, commented out if the owner prefers to keep it).

**Phase 4: abuse prevention.** DONE (4 Dec 2026): `src/lib/rate-limit.ts` +
`src/lib/api-auth.ts` (requireUser, enforceRateLimit, guest-cookie demo gating) wired
into /api/coach (auth + 20/min per user, 10/min per IP for demo), /api/notifications
(GET/PATCH 60/min, POST restricted to self-notify), /api/quality-score (5/min,
self-only; batch mode removed from the client route). Coach input caps mirror DB
constraints. `migration/phase4-abuse-prevention.sql` adds posts content CHECKs.
Blocked users are filtered from discovery (matches page) in addition to the existing
social-feed filter. The limiter is per-instance memory: documented limitation, swap
for a shared store when scaling.

**Phase 5: DONE in code (4 Dec 2026, commit 6ff5719 + security round 2ebafbf).**
vitest configured; 32 unit tests passing (matching algorithm, message sanitizer,
demo-mode helper incl. the prefix-guessing regression, rate limiter, API
auth/guest routing + identity binding, IP trust model). Remaining: integration smoke
tests against a Supabase staging branch (blocked: needs live credentials, owner-side)
and GitHub Actions enablement (the workflow file lives in docs/CI_WORKFLOW.md because
the GitHub token lacks the `workflow` scope to push `.github/workflows/`).

**Phase 6: product completeness.** Events/rooms wiring to the real schema, notifications
web-push (VAPID), transactional email, accessibility pass, responsive QA, production
domain cutover and Search Console.

## 3. Test matrix (built out in Phase 5)

| Area | Case | Expected |
|---|---|---|
| Chat | Open /messages/<demo-id> signed in as a real user | Unavailable state, no demo data |
| Chat | Open /messages/<real-match-id> as a non-participant | Unavailable state (RLS blocks) |
| Chat | Send message as authenticated participant | Persisted insert; appears once (no dup on realtime echo) |
| Chat | Recipient receives realtime insert | Message appears; delivered_at set; seen_at set when chat open |
| Chat | Message > 4000 chars or control chars | Trimmed/rejected before insert |
| Chat | Typing broadcast + presence | Other user's indicator toggles; online status correct |
| Demo | Guest mode / Supabase unconfigured | Demo profiles + demo chat + simulated reply allowed |
| Messages list | Authenticated user, no accepted matches | Empty state (not DEMO_MATCHES) |
| Auth | Google OAuth callback | Session established; profile row created or existing kept |
| Security | Anonymous insert to a storage bucket | Denied after hardening migration |
| Security | Client insert into another user's notifications | Denied after hardening migration |
| API | /api/coach without a session | 503 without admin env, 401 with env (verified) |

## 4. Risks
- Policy migrations DROP then CREATE policies: not data-destructive, but run in a
  staging branch or reviewed in the SQL editor first.
- Tightening storage policies breaks uploads done with the anon key unauthenticated;
  all uploads in the codebase happen after login with the user's own token, so impact
  is low. Verified paths: social post upload, story upload, profile photos, avatar
  crop upload.
- Changing demo behavior may surprise Orchids visual previews; demo stays fully
  functional behind the explicit "Demo Mode" entry on /auth.


## Security review round (4 Dec 2026, independent review of the branch)

Six findings addressed in one commit (auth/identity, abuse-prevention honesty, migration safety, privacy policies). No SQL has been run; every migration remains owner-approval-gated.

1. `/api/coach` demo path: was reachable whenever the admin env was absent. Now `resolveApiRouteMode` gates it: the demo path requires the explicit `nomance_guest_mode` cookie; no config + no cookie returns 503 (via requireUser); configured requires requireUser.
2. `/api/coach` identity binding: the chat profile-context lookup is keyed to `requireUser`'s session user id (`bindProfileUserId`); the client-supplied body `userId` is removed from destructuring and deliberately ignored. Guests get no profile context.
3. `/api/notifications`: GET/POST/PATCH all use `resolveApiRouteMode`; every demo branch requires the explicit guest cookie AND is IP rate-limited (GET 30/min, PATCH 30/min, POST 10/min); all authenticated branches use `requireUser` (the hand-rolled token parsing is gone); POST still only allows self-notification.
4. Rate limiter honesty: `clientIdentifier` documents the trusted-proxy assumption (platform edge owns x-forwarded-for; a verbatim-proxy deployment must not trust IP limits) and fails closed to a shared "unknown" bucket. The per-instance in-memory limiter is documented as best-effort, NOT robust production abuse prevention; a `RateLimitStore` interface + `setRateLimitStore()` swap point is prepared for a shared store (Upstash/Supabase) without changing behavior.
5. Phase 3 SQL, `host_id` drop: now requires explicit session approval (`SELECT set_config('app.phase3_drop_host_id','true',false)`); aborts before dropping when any row would be left with NULL `created_by`, or when foreign keys, views, triggers, or policies still reference `host_id`. Default behavior preserves `host_id`.
6. Phase 3 SQL privacy: rooms with `invite_only` are no longer world-readable (creator + members only); `room_members` visibility follows room privacy (replaces the blanket public-members policy); events public SELECT kept with the product rationale documented (public discovery feed, no privacy column exists); a restrictive invite-only JOIN policy is provided commented out pending a product decision (no invite table exists).
7. Phase 1 SQL preflight 3b: same-named policies are compared against the intended definition (command, roles, predicate essentials) before any drop/recreate; a mismatch aborts for owner review instead of silently overwriting. RLS-enabled state is verified for storage.objects, notifications, quality_score_log.


## Security review round 2 (4 Dec 2026, review of commit 2ebafbf)

1. IP trust model: `clientIdentifier` now prefers the Vercel platform header
   (`x-vercel-forwarded-for`, then `x-real-ip`, then `x-forwarded-for`), verified
   against Vercel's docs ("we currently overwrite the X-Forwarded-For header and do
   not forward external IPs ... to prevent IP spoofing"). Outside a trusted edge it
   FAILS CLOSED to a shared "untrusted" bucket; caller-supplied leading
   x-forwarded-for values cannot mint identities. A verified deployment can opt into
   rightmost-entry trust via `NOMANCE_TRUSTED_PROXY_COUNT=n`. Regression tests cover
   header rotation and the shared-bucket behavior. The earlier live-test reading
   ("different x-forwarded-for got 200") was a local-server artifact: locally no edge
   exists, so the header was client-controlled; on Vercel the edge strips it.
2. Room/membership policies rebuilt on SECURITY DEFINER helpers
   (`nomance_is_room_member`, `nomance_is_room_open`, `nomance_is_room_creator`),
   eliminating the mutual-recursion risk between the rooms and room_members policies
   and keeping every helper self-guarded (answers only about auth.uid()).
   Self-membership reads are explicit (a user always sees their own membership row,
   including in invite-only rooms); other members of invite-only rooms stay hidden.
   Membership INSERT is ACTIVE (no longer a commented draft): self-join on open
   rooms, creator-seed on invite-only rooms; DELETE stays self-leave. No UI change
   needed: non-members cannot see invite-only rooms at all, so no join button can
   strand them. event_participants INSERT/DELETE are pinned self-join/self-leave;
   its public SELECT is documented as the product decision for the public events feed.

## Security review round 3 (4 Dec 2026, final gate before Phase 6)

1. Phase 3 helpers carry no user-id argument anymore: `nomance_is_room_member(room_id)`,
   `nomance_is_room_creator(room_id)`, `nomance_is_room_open(room_id)` all derive the
   identity from `auth.uid()` internally, so a caller (including via Supabase RPC,
   which exposes public-schema functions) cannot name another user and invite-only
   membership cannot be probed for third parties. `search_path` is pinned to
   `pg_catalog, public` with every referenced object schema-qualified; the default
   PUBLIC execute grant is revoked and the minimum set for policy evaluation
   (anon, authenticated, service_role) is granted explicitly, with the reasoning
   documented in-file: RLS policies evaluate in the calling role's context and anon
   legitimately reads open rooms, so anon keeps execute while safety rests on the
   identity derivation, not the grant list. RPC exposure is documented: each function
   answers only about the caller themselves; `nomance_is_room_open` returns true only
   for already-public rooms, so it is not an oracle for hidden rooms.
2. Guest `/api/coach` can no longer reach OpenAI under any configuration: the guest
   cookie is client-forgeable and the in-memory limiter is per-instance, so the paid
   API gate is now structural, not throttling. Guest requests always get the local
   fallback responses, whether or not OPENAI_API_KEY exists; OpenAI-backed answers
   require a real authenticated session user. The chat fallback selection is now
   deterministic (stable hash of message + history length) instead of random.
   Regression tests (tests/coach-guest-gate.test.ts) prove, with a key present in the
   environment and the network layer stubbed to fail loudly: guest chat, bio and
   photo requests answer locally with zero network calls; repeated requests give the
   identical answer; rate limiting still applies and never touches OpenAI.

## Phase 6 (4 Dec 2026): hardening, OAuth robustness, Events + Rooms wiring, honest notifications, a11y + smoke E2E

Delivered on `feat/production-readiness-phase1` (commits 7af324b, 4644fa0, 6bcc080, de1da70, 942a280, 84e893e):

- **Middleware hardening (D9, 7af324b)**: malformed/expired auth fails closed
  (no fail-open), session cookie handling hardened; guest mode preserved
  intentionally. Covered by `tests/middleware.test.ts`.
- **OAuth callback robustness (4644fa0)**: username candidates are sanitized
  and retried deterministically (base, base-<short id>, -2..-5) with the DB
  UNIQUE constraint as the last word; a live 23505 race triggers the next
  candidate. Profile-creation failures keep the session and land on
  /onboarding with a visible `profile_error` banner (recoverable, not
  silently swallowed). `tests/oauth-callback.test.ts` (5 tests).
- **Events + Interest Rooms wired to the aligned schema (6bcc080)**: demo
  isolation (samples only for guest/unconfigured contexts, never substituted
  for authenticated users on empty or error); honest join/leave with checked
  errors and explicit capacity/invite-only guards (`src/lib/events-rooms.ts`,
  6 unit tests); real room creation dialog (name/description/topic +
  invite-only toggle, INSERT with `created_by` per policy); invite-only
  badge, real member counts via a grouped `room_members` count query, and a
  creator marker on room cards. Realtime channels already covered
  events/participants/rooms/members and now refetch after creation.
- **Honest notifications (de1da70)**: authenticated users get real
  notifications with real empty states (no demo substitution on error);
  read-state updates are scoped with `.eq(user_id)`, revert optimistically on
  failure, and a realtime UPDATE handler syncs read state across tabs. No
  web push / email delivery added: those need proper opt-in, provider config
  and privacy handling that do not exist yet, so nothing is faked.
- **Accessibility + route availability smoke (942a280, refined in the Phase 6
  review round)**: all 15 icon-only buttons across pages audited and given
  accurate `aria-label`s; images already carry alt text.
  `scripts/smoke-routes.mjs` (`npm run smoke`) boots the server and asserts
  every primary route answers without 5xx. Scope honesty: HTTP status only,
  no authenticated behaviour, realtime, or interactions, so it is a ROUTE
  AVAILABILITY smoke, not end-to-end coverage. Playwright was deliberately
  skipped (browser download not needed for a dependency-light repo; workspace
  disk-constrained). Owner step for real browser E2E:
  `npm i -D @playwright/test && npx playwright install` then drive
  /auth -> /onboarding -> /discover-or-search -> /messages flows.

- **Phase 6 review-round fixes (4 Dec 2026 evening)**:
  * Events: real `event_participants` counts fetched and merged into the UI
    state (no more client-guessed counts); host is persisted into
    `event_participants` on event creation, with compensating delete of the
    unhosted event if that insert fails; duplicate-join preflight; the
    guarded `join_event` RPC is called first, with fallback to the direct
    insert until the migration is applied.
  * `migration/phase6-events-capacity.sql` (OWNER STEP, idempotent, not run):
    a READ-ONLY duplicate preflight that runs FIRST and raises one actionable
    exception (duplicate group count, extra-row total, sample event/user ids)
    BEFORE any schema change, with a companion read-only review query in a
    comment for manual inspection; the migration deletes and merges nothing,
    so de-duplication stays an explicit owner decision. Then the unique
    `(event_id, user_id)` constraint, the atomic SECURITY DEFINER
    `join_event(uuid)` whose existing-membership check runs BEFORE the
    capacity check (a repeated call for an already-joined user is an
    idempotent no-op success even when the event is full; the constraint
    stays the final race guard), and a backfill that adds every missing host
    as a participant. Until it is applied, DB-side capacity enforcement does
    not exist; the client preflight is guidance only.
  * Invite-only rooms: the creation toast and dialog no longer claim invitees
    can be added; there is no invite table or invitee flow yet, so the copy
    says only the creator can see the room for now.
  * OAuth callback: `next` is normalized through URL parsing
    (`resolveNextUrl`) and only same-origin relative paths are honoured,
    falling back to `/social`; regression tests cover protocol-relative,
    scheme, absolute-foreign, backslash and NUL bypasses, plus an end-to-end
    route-level redirect check.

- **CI (84e893e)**: `.github/workflows/ci.yml` runs lint, typecheck, unit
  tests, and build on the feature branch and PRs. (Committed via the GitHub
  API because the local token lacks `workflow` scope.)

## Phase 7 coverage round (4 Dec 2026, commits 0b4223b..86b431b)

- Real-browser Playwright E2E suites (`0b4223b`): guest demo flow and
  explicitly mocked authenticated flows (mock Supabase server, no live
  credentials); package-lock fix (`183ca54`).
- Opt-in shared Supabase-backed rate-limit store (`711668c`, `86b431b`):
  per-instance in-memory limiter stays default; `RATE_LIMIT_STORE=supabase`
  (after `phase7-rate-limit-store.sql`) makes API limits global across
  serverless instances, failing open to in-memory if the RPC is missing.
- CI verification: runs on `86b431b` green (47371478825 push, 47371491499
  pull_request); Vercel preview deployments for both projects succeeded on
  `86b431b` (failures at `711668c` were the same missing-module cause).
- The e2e CI job is authored but not committed: blocked on the Workflows
  permission; see docs/CI_WORKFLOW.md and docs/PRODUCTION_CHECKLIST.md.

## Phase 7 addendum: event_type audit (4 Dec 2026)

Finding: the events page renders events in three tabs that filter on exact
`event_type` values (`meetup`, `speed_dating`, `interest_room`). A row with any
other `event_type` value is discoverable by no tab: it is invisible on the
events page, though its deep link still opens (the detail page does not branch
on `event_type`).

Entry points checked:
- Create-event form (`src/app/events/page.tsx`): the type select offers only
  the three values, so the UI cannot produce an unknown type.
- Schema: `migration/consolidated-database-setup.sql` defines `event_type TEXT
  DEFAULT 'meetup'` with NO check constraint, and its own comment names a
  FOURTH value, `online`, alongside the three the UI renders. Any seed row,
  manual insert, or authenticated Supabase insert using `online` (or any other
  string) creates an event that renders nowhere.
- API routes: none create events (client-side Supabase inserts only).
- Badge rendering is guarded (unknown types skip the badge), so nothing
  crashes; the event is silently unlisted.

Update (4 Dec 2026, ~23:30 IST): option 1 is IMPLEMENTED (eventMatchesTab in
src/lib/events-rooms.ts; 'online' now renders in the default tab with its
existing 'Virtual Event' badge). Unit + mocked-E2E coverage added. Options 2
and 3 remain the owner's product call.

Original options:
1. UI fallback (code-only): render unknown types in the first tab with a
   generic badge. Smallest change, no SQL, no owner gate.
2. DB check constraint in a future owner-approved migration
   (`ALTER TABLE public.events ADD CONSTRAINT events_event_type_check CHECK
   (event_type IN ('meetup','speed_dating','interest_room'))`) plus aligning
   the schema comment (retire `online`). Owner-gated.
3. Document only, accept the current behavior.

Recommendation: option 1 now (code-only, reversible), option 2 folded into the
next owner-gated migration round.
