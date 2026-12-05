-- ============================================================
-- NOMANCE PHASE 1 SECURITY HARDENING (v2, fail-safe + rerunnable)
-- Run in the Supabase SQL editor AFTER REVIEW. Never deletes or
-- merges user data: every check below ABORTS the whole script with an
-- actionable message when the database is not in the expected state.
-- Idempotent: safe to run again after the blocker is resolved.
-- Pairs with docs/AUDIT_AND_PLAN.md (D3, D4, D6, D7) and with
-- migration/phase1-match-dedup-review.sql (read-only duplicate report).
--
-- Upload path conventions verified in the app code (do not change the
-- SQL without re-verifying):
--   posts bucket          -> "posts/<user.id>/<random>.<ext>"
--   stories bucket        -> "stories/<user.id>/<random>.<ext>"
--   profile_photos bucket -> "<user.id>/<timestamp>.jpg"
--   avatars bucket        -> no upload call exists in the app today;
--                            policy assumes "<user.id>/..." layout.
-- ============================================================

-- ============================================================
-- PREFLIGHT 1: duplicate unordered match pairs and self-matches.
-- The unique index in section 4 would fail on them anyway; we abort
-- FIRST with a report so nothing is half-applied. Remediation is a
-- reviewed manual step (see migration/phase1-match-dedup-review.sql);
-- this script never deletes or merges match history.
-- ============================================================
DO $$
DECLARE
  dup_count integer;
  self_count integer;
  sample_rows text;
BEGIN
  SELECT count(*) INTO dup_count FROM (
    SELECT least(user_1, user_2) AS pa, greatest(user_1, user_2) AS pb
    FROM public.matches
    GROUP BY 1, 2
    HAVING count(*) > 1
  ) d;

  SELECT count(*) INTO self_count FROM public.matches WHERE user_1 = user_2;

  IF dup_count > 0 OR self_count > 0 THEN
    SELECT string_agg(format('%s <-> %s (%s rows)', pa, pb, n), E'\n  ')
      INTO sample_rows
      FROM (
        SELECT least(user_1, user_2)::text AS pa, greatest(user_1, user_2)::text AS pb,
               count(*)::int AS n
        FROM public.matches
        GROUP BY 1, 2
        HAVING count(*) > 1 OR min(user_1) = max(user_1)
        LIMIT 10
      ) s;

    RAISE EXCEPTION USING
      MESSAGE = format(
        'Preflight failed: %s duplicate unordered match pair(s), %s self-match row(s).',
        dup_count, self_count),
      DETAIL = coalesce('Pairs found: ' || chr(10) || '  ' || sample_rows, 'No detail.'),
      HINT = 'Run migration/phase1-match-dedup-review.sql to inspect every affected row, decide with the owner which rows to keep, and only then remediate. This script does not merge or delete match history automatically.';
  END IF;
END $$;

-- ============================================================
-- PREFLIGHT 2: unexpected anonymous INSERT policies on storage.objects.
-- We replace only the four policies this project created; if other
-- anon-writable policies exist under different names, review them
-- manually instead of letting this script silently coexist with them.
-- ============================================================
DO $$
DECLARE stray_names text;
BEGIN
  SELECT string_agg(policyname, ', ') INTO stray_names
  FROM pg_policies
  WHERE schemaname = 'storage'
    AND tablename = 'objects'
    AND cmd = 'INSERT'
    AND 'anon' = ANY (roles)
    AND policyname NOT IN (
      'Anyone can upload posts',
      'Anyone can upload stories',
      'Anyone can upload profile photos',
      'Anyone can upload avatars'
    );

  IF stray_names IS NOT NULL THEN
    RAISE EXCEPTION USING
      MESSAGE = 'Preflight failed: unexpected anonymous INSERT policy on storage.objects.',
      DETAIL = 'Found: ' || stray_names,
      HINT = 'Review and drop or fix those policies manually, then rerun this script.';
  END IF;
END $$;

-- ============================================================
-- PREFLIGHT 3: unexpected INSERT policies on notifications and
-- quality_score_log that would keep client-side writes possible.
-- ============================================================
DO $$
DECLARE stray_names text;
BEGIN
  SELECT string_agg(table_name || ': ' || policyname, ', ') INTO stray_names
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN ('notifications', 'quality_score_log')
    AND cmd = 'INSERT'
    AND (
      'anon' = ANY (roles)
      OR 'authenticated' = ANY (roles)
      OR roles = ARRAY['public'::name]
    )
    AND policyname NOT IN ('System can insert notifications', 'System can insert score log');

  IF stray_names IS NOT NULL THEN
    RAISE EXCEPTION USING
      MESSAGE = 'Preflight failed: unexpected client-writable INSERT policy on notifications/quality_score_log.',
      DETAIL = 'Found: ' || stray_names,
      HINT = 'Review those policies manually (the app only writes these tables via the service-role API routes), then rerun this script.';
  END IF;
END $$;

-- ============================================================
-- PREFLIGHT 3b (security review, 4 Dec 2026): same-named policies are
-- never silently overwritten. For every policy name this file drops and
-- recreates, an existing policy is compared against the intended
-- definition (command, roles, and the security-critical parts of its
-- predicate). Any mismatch ABORTS the run for owner review instead of
-- overwriting a legitimate policy that merely shares a name. RLS state is
-- verified too: with RLS disabled the policies below would mean nothing.
-- Live-schema note (5 Dec 2026): notifications and quality_score_log do
-- NOT exist on the live database. All checks below now use to_regclass
-- so an absent table is reported and skipped instead of aborting.
-- ============================================================
DO $$
DECLARE
  v_legacy text;
  v_owned text;
  v_service text;
BEGIN
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'storage.objects'::regclass) IS NOT TRUE THEN
    RAISE EXCEPTION 'preflight: RLS is not enabled on storage.objects; the policies below would not apply. Review before running.';
  END IF;
  IF to_regclass('public.notifications') IS NULL THEN
    RAISE NOTICE 'preflight: public.notifications does not exist on this database; notifications policy sections will be SKIPPED (live-schema audit 5 Dec 2026: table absent).';
  ELSIF (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.notifications')) IS NOT TRUE THEN
    RAISE EXCEPTION 'preflight: RLS is not enabled on public.notifications; the policies below would not apply. Review before running.';
  END IF;
  IF to_regclass('public.quality_score_log') IS NOT NULL THEN
    IF (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.quality_score_log')) IS NOT TRUE THEN
      RAISE EXCEPTION 'preflight: RLS is not enabled on public.quality_score_log; the policies below would not apply. Review before running.';
    END IF;
  END IF;

  -- The four legacy "Anyone can upload X" names are safe to drop ONLY in
  -- their known insecure shape (an anonymous INSERT). Anything else wearing
  -- that name is treated as a legitimate policy and the run aborts.
  SELECT string_agg(policyname || ' (cmd=' || cmd || ', roles=' || array_to_string(roles, ',') || ')', '; ')
    INTO v_legacy
  FROM pg_policies
  WHERE schemaname = 'storage' AND tablename = 'objects'
    AND policyname IN (
      'Anyone can upload posts', 'Anyone can upload stories',
      'Anyone can upload profile photos', 'Anyone can upload avatars')
    AND NOT (
      cmd = 'INSERT'
      AND ('anon' = ANY (roles) OR 'public' = ANY (roles))
    );

  -- The four replacement policies must match the intended definition
  -- (INSERT, authenticated-only, bucket + own-path predicate) before this
  -- file drops and recreates them.
  SELECT string_agg(policyname || ' (cmd=' || cmd || ', roles=' || array_to_string(roles, ',') || ')', '; ')
    INTO v_owned
  FROM pg_policies
  WHERE schemaname = 'storage' AND tablename = 'objects'
    AND policyname IN (
      'Authenticated uploads own posts path', 'Authenticated uploads own stories path',
      'Authenticated uploads own profile photos path', 'Authenticated uploads own avatars path')
    AND NOT (
      cmd = 'INSERT'
      AND 'authenticated' = ANY (roles)
      AND NOT ('anon' = ANY (roles) OR 'public' = ANY (roles))
      AND with_check LIKE '%storage.foldername(name)%'
      AND with_check LIKE '%auth.uid()::text%'
      AND (
           (policyname LIKE '%posts%'           AND with_check LIKE '%posts%')
        OR (policyname LIKE '%stories%'         AND with_check LIKE '%stories%')
        OR (policyname LIKE '%profile photos%'  AND with_check LIKE '%profile_photos%')
        OR (policyname LIKE '%avatars%'         AND with_check LIKE '%avatars%')
      )
    );

  -- The legacy service-write names must be service-role-only INSERTs before
  -- they are dropped and recreated under new names.
  SELECT string_agg(table_name || ': ' || policyname || ' (roles=' || array_to_string(roles, ',') || ')', '; ')
    INTO v_service
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN ('notifications', 'quality_score_log')
    AND policyname IN ('System can insert notifications', 'System can insert score log')
    AND NOT (
      cmd = 'INSERT'
      AND 'service_role' = ANY (roles)
      AND NOT ('anon' = ANY (roles) OR 'authenticated' = ANY (roles) OR 'public' = ANY (roles))
    );

  IF v_legacy IS NOT NULL OR v_owned IS NOT NULL OR v_service IS NOT NULL THEN
    RAISE EXCEPTION USING
      MESSAGE = 'Preflight failed: existing policies share names with policies this script would drop/recreate but do not match the intended definitions.',
      DETAIL = coalesce(v_legacy, '') || coalesce(' | ' || v_owned, '') || coalesce(' | ' || v_service, ''),
      HINT = 'Compare each listed policy''s command, roles and predicate against the intended definition in this file. Rename or reconcile them with the owner, then rerun. Nothing was changed.';
  END IF;
END $$;

-- ============================================================
-- PREFLIGHT 3c (rerun safety, round 3, 5 Dec 2026): the target policy
-- names created in section 2 ("Service role can insert ...") must
-- either be absent or already match the exact intended shape (INSERT,
-- service_role only, WITH CHECK (true)). An unexpected same-named
-- definition ABORTS the run for owner review instead of being silently
-- kept or blindly recreated: a rerun after a prior/partial application
-- would otherwise fail with a duplicate policy name. Absent tables are
-- excluded via to_regclass and skipped cleanly.
-- ============================================================
DO $$
DECLARE v_bad text;
BEGIN
  SELECT string_agg(tablename || ': ' || policyname || ' (cmd=' || cmd || ', roles=' || array_to_string(roles, ',') || ', with_check=' || coalesce(with_check, 'null') || ')', '; ')
    INTO v_bad
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN (
      SELECT c.relname FROM pg_class c
      WHERE c.oid IN (to_regclass('public.notifications'), to_regclass('public.quality_score_log'))
        AND c.relnamespace = 'public'::regnamespace
    )
    AND policyname IN ('Service role can insert notifications', 'Service role can insert score log')
    AND NOT (
      cmd = 'INSERT'
      AND roles = ARRAY['service_role'::name]
      AND lower(coalesce(with_check, '')) = 'true'
    );

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION USING
      MESSAGE = 'Preflight failed: a section-2 target policy exists with an unexpected definition.',
      DETAIL = 'Found: ' || v_bad,
      HINT = 'Compare the listed policy against the intended shape (INSERT, service_role only, WITH CHECK (true)) in this file. Reconcile it with the owner, then rerun. Nothing was changed.';
  END IF;
END $$;

-- ============================================================
-- PREFLIGHT 4: existing storage objects must already follow the
-- upload layout each new policy assumes, otherwise the policies would
-- strand existing objects or encode a wrong assumption about the app.
-- Buckets that do not exist are skipped with a NOTICE.
-- ============================================================
DO $$
DECLARE
  b text;
  bad integer;
  missing text := '';
BEGIN
  FOREACH b IN ARRAY ARRAY['posts', 'stories', 'profile_photos', 'avatars'] LOOP
    IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = b) THEN
      missing := missing || b || ' ';
      CONTINUE;
    END IF;

    IF b IN ('posts', 'stories') THEN
      -- expects "<bucket>/<user-uuid>/..."
      SELECT count(*) INTO bad FROM storage.objects
      WHERE bucket_id = b
        AND (
          (storage.foldername(name))[1] IS DISTINCT FROM b
          OR (storage.foldername(name))[2] IS NULL
          OR (storage.foldername(name))[2] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        );
    ELSE
      -- expects "<user-uuid>/..."
      SELECT count(*) INTO bad FROM storage.objects
      WHERE bucket_id = b
        AND (storage.foldername(name))[1] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    END IF;

    IF bad > 0 THEN
      RAISE EXCEPTION USING
        MESSAGE = format('Preflight failed: %s object(s) in bucket %s do not follow the expected upload path layout.', bad, b),
        HINT = 'Inspect those objects first (SELECT bucket_id, name FROM storage.objects WHERE bucket_id = ...). Either the app layout changed or legacy objects exist; adjust the policies to reality instead of running this script as-is.';
    END IF;
  END LOOP;

  IF missing <> '' THEN
    RAISE NOTICE 'Buckets not found (skipped, no policy created): %', missing;
  END IF;
END $$;

-- ============================================================
-- 1. STORAGE: uploads require a signed-in user who owns the path.
--    Rerunnable: drops only the four known policy names, then recreates
--    per bucket that exists.
-- ============================================================
DROP POLICY IF EXISTS "Anyone can upload posts" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can upload stories" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can upload profile photos" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can upload avatars" ON storage.objects;

DROP POLICY IF EXISTS "Authenticated uploads own posts path" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated uploads own stories path" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated uploads own profile photos path" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated uploads own avatars path" ON storage.objects;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'posts') THEN
    CREATE POLICY "Authenticated uploads own posts path"
      ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = 'posts'
        AND (storage.foldername(name))[1] = 'posts'
        AND (storage.foldername(name))[2] = auth.uid()::text
      );
  END IF;

  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'stories') THEN
    CREATE POLICY "Authenticated uploads own stories path"
      ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = 'stories'
        AND (storage.foldername(name))[1] = 'stories'
        AND (storage.foldername(name))[2] = auth.uid()::text
      );
  END IF;

  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'profile_photos') THEN
    CREATE POLICY "Authenticated uploads own profile photos path"
      ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = 'profile_photos'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;

  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'avatars') THEN
    CREATE POLICY "Authenticated uploads own avatars path"
      ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;
END $$;

-- ============================================================
-- 2. NOTIFICATIONS + QUALITY SCORE LOG: writes belong to the server
--    (service role) only. The app already inserts these via the
--    service-role API routes; no client insert exists in the codebase
--    (verified by search across src/).
-- ============================================================
-- Live-schema audit (5 Dec 2026): notifications and quality_score_log do
-- NOT exist on the live database. Guarded below: absent tables are skipped
-- with a NOTICE instead of aborting the run; present tables get the same
-- service-role-only policy swap as before.
-- Rerun safety (round 3): the legacy name is dropped whenever present,
-- and the target policy is created ONLY when absent. Preflight 3c has
-- already verified that an existing target policy matches the intended
-- service-role-only INSERT shape, so preserving it is safe and a rerun
-- after a prior/partial application is now a clean no-op, not a
-- duplicate-name failure.
DO $$
BEGIN
  IF to_regclass('public.notifications') IS NULL THEN
    RAISE NOTICE 'skipped: public.notifications does not exist; no notifications policy created (live-schema audit 5 Dec 2026: table absent).';
  ELSE
    DROP POLICY IF EXISTS "System can insert notifications" ON public.notifications;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'notifications'
        AND policyname = 'Service role can insert notifications'
    ) THEN
      CREATE POLICY "Service role can insert notifications"
        ON public.notifications FOR INSERT TO service_role WITH CHECK (true);
    ELSE
      RAISE NOTICE 'notifications: "Service role can insert notifications" already present in the intended service-role-only shape; preserved, nothing recreated.';
    END IF;
  END IF;

  IF to_regclass('public.quality_score_log') IS NULL THEN
    RAISE NOTICE 'skipped: public.quality_score_log does not exist; no score-log policy created (live-schema audit 5 Dec 2026: table absent).';
  ELSE
    DROP POLICY IF EXISTS "System can insert score log" ON public.quality_score_log;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'quality_score_log'
        AND policyname = 'Service role can insert score log'
    ) THEN
      CREATE POLICY "Service role can insert score log"
        ON public.quality_score_log FOR INSERT TO service_role WITH CHECK (true);
    ELSE
      RAISE NOTICE 'quality_score_log: "Service role can insert score log" already present in the intended service-role-only shape; preserved, nothing recreated.';
    END IF;
  END IF;
END $$;

-- ============================================================
-- 3. MESSAGE CONTENT LIMITS (mirror of the client-side 4000 cap).
--    Rerunnable: each constraint is added only when absent.
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'messages_content_not_empty'
      AND conrelid = 'public.messages'::regclass
  ) THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_content_not_empty CHECK (char_length(btrim(content)) > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'messages_content_max_len'
      AND conrelid = 'public.messages'::regclass
  ) THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_content_max_len CHECK (char_length(content) <= 4000);
  END IF;
END $$;

-- ============================================================
-- 4. MATCHES: one row per unordered pair, no self-matches.
--    Preflight 1 already guaranteed the data is clean; this adds the
--    guards. Rerunnable. NO backfill or deduplication happens here.
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'matches_no_self'
      AND conrelid = 'public.matches'::regclass
  ) THEN
    ALTER TABLE public.matches ADD CONSTRAINT matches_no_self CHECK (user_1 <> user_2);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_matches_pair_unordered
  ON public.matches (least(user_1, user_2), greatest(user_1, user_2));

-- ============================================================
-- 5. MESSAGES: receipt timestamps cannot precede send time.
--    Rerunnable. NOTE: existing rows that already violate these
--    checks (e.g. seen_at < created_at from clock skew) will make the
--    ALTER fail loudly; nothing is rewritten automatically.
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'messages_seen_after_sent'
      AND conrelid = 'public.messages'::regclass
  ) THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_seen_after_sent
      CHECK (seen_at IS NULL OR seen_at >= created_at);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'messages_delivered_after_sent'
      AND conrelid = 'public.messages'::regclass
  ) THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_delivered_after_sent
      CHECK (delivered_at IS NULL OR delivered_at >= created_at);
  END IF;
END $$;
