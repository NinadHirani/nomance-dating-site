> **Pilot hold:** New self-registration is disabled in this draft UI, and OAuth requires owner-verified existing-account-only configuration. This client restriction is not an authentication security boundary: disable public signups at Supabase Auth and verify invitations, age policy, blocking, reporting, storage rules and staffed moderation before exposing real registrations. When the shared rate limiter is selected, outages or invalid RPC results now reject protected API requests instead of admitting unlimited requests. No payment or production migration is included.

# Nomance Dating Site

A dating platform built around intentional connections — matching people by shared values and relationship goals instead of surface-level swiping.

## Stack

- **Frontend**: Next.js 15 (App Router), React 19, TypeScript
- **Styling**: Tailwind CSS v4, Framer Motion
- **Backend**: Supabase (Auth, PostgreSQL, Realtime, Storage)
- **UI**: Radix primitives + custom components

## Running locally

```bash
npm install
npm run dev
```

Runs at [http://localhost:3000](http://localhost:3000).

## Project structure

```
src/
├── app/           # Pages and routes
│   ├── auth/      # Login / signup
│   ├── social/    # Main feed with swipeable posts
│   ├── messages/  # Conversations and real-time chat
│   ├── matches/   # Match management
│   ├── search/    # Discovery with filters
│   ├── events/    # Community events
│   ├── coach/     # AI dating coach (bio review, photo tips)
│   ├── profile/   # Profile view and edit
│   └── onboarding/
├── components/    # Shared components
│   └── ui/        # Base UI primitives
├── hooks/         # Custom React hooks
└── lib/           # Supabase client, utilities
```

## Environment variables

Create a `.env.local` file with:

```
# Required
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_ANON_KEY=...

# Server-side only (API routes: notifications, quality score)
SUPABASE_SERVICE_ROLE_KEY=...

# Optional: enables the AI dating coach (falls back to built-in tips without it)
OPENAI_API_KEY=...
```

Without Supabase credentials the app runs in demo mode with sample profiles.

## Database

Run the SQL files in `migration/` in your Supabase SQL editor. See `DATABASE_SETUP_GUIDE.md` and `SUPABASE_SETUP.md` (Google OAuth) for details.

## Coach input safeguards

The coach authenticates/rate-limits before reading a bounded 64 KiB body. Conversation history accepts only user/assistant text (12 turns, 16,000 combined characters), with no caller-supplied system messages or profile identifiers. The authenticated provider path requests at most 600 completion tokens; profile context selects only values and intent. Guest mode remains local and never calls a paid provider.

## Profile privacy and adult-only pilot

Onboarding and profile editing check the exact date of birth (18+), require successful server saves for real users, and keep fictional demo drafts separate from authenticated accounts. The app rounds newly shared coordinates to a 0.25-degree grid before persistence; sharing is optional and reversible. Legacy browser drafts are no longer read and are cleared on sign-out. Demo uploads and location access are disabled.

**Not production age verification.** The UI is self-attestation only. Existing rows may contain raw coordinates or invalid dates; no live data has been edited. The [review-only SQL safeguards](docs/sql/profile-admission-draft.sql) reject invalid new/updated dates or unrounded locations, but permit provisional null dates. Run the disposable PostgreSQL fixture before any staging review. The constraints are initially NOT VALID: audit legacy rows, plan a consent-preserving migration/quarantine and validate them before live use; existing invalid rows cannot be updated until fixed. Do not execute the legacy destructive setup scripts on a populated database. A separate private age/admission record, tightly scoped RLS and public-safe profile projections, storage moderation, confirmed adult access to matching/messages, and a staffed reporting process remain mandatory before a real dating pilot. Current coarse areas can still reveal information; they are not anonymous.

## Scripts

```bash
npm run dev     # dev server
npm run build   # production build (fails on type errors)
npm run lint    # ESLint
```
