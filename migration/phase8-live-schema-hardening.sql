-- ============================================================
-- NOMANCE PHASE 8: LIVE-SCHEMA HARDENING (v2, 5 Dec 2026)
-- OWNER STEP: run in the Supabase SQL editor after review. Nothing here
-- is executed by the agent. Idempotent: safe to re-run. Never deletes
-- or merges user data.
--
-- Source: live-schema audit of project ngftjzquzmsfjjbwnuts reported by
-- the owner's ChatGPT review on 5 Dec 2026:
--   * public.handle_new_user() is SECURITY DEFINER and EXECUTE is still
--     granted to anon and authenticated. The auth trigger does not need
--     client grants; exposing a definer function to anon is attack
--     surface. Section 1 revokes the grants.
--   * public.increment_likes_count(uuid) has a mutable search_path.
--     A definer function with a caller-controlled search_path can be
--     redirected at malicious objects. Sections 3: the search_path pin
--     is a REVIEWED step, NOT applied by this file.
--
-- v2 change (5 Dec 2026, ChatGPT round-2 review): the actual function
-- BODIES live on the live database and could NOT be inspected from here
-- (no Supabase access, no migration history). The repo's own SQL even
-- disagrees with itself:
--   * migration/database-setup.sql defines increment_likes_count with a
--     schema-qualified UPDATE (public.posts) and handle_new_user with a
--     qualified INSERT (public.profiles).
--   * migration/complete-schema-update.sql defines the same
--     increment_likes_count with an UNQUALIFIED UPDATE (posts).
-- ALTER FUNCTION ... SET search_path = '' is only safe when every table
-- reference in the ACTUAL body is schema-qualified; applied to an
-- unqualified body it breaks the function outright (the `posts` variant
-- would fail with `relation "posts" does not exist` on the next like).
-- So v2 applies only the provably safe grants changes (sections 1-2)
-- and hands the search_path pins to the owner with a read-only review
-- procedure (section 3). The repo definitions were aligned in the same
-- PR (qualified names + pinned search_path) so fresh setups are born
-- safe; the live bodies still need the owner's one-query check.
--
-- Why the REVOKE is safe for the signup trigger: PostgreSQL checks
-- EXECUTE on a trigger function when the trigger is CREATED, not on
-- every firing, so the auth.users trigger keeps working after the
-- client grants are revoked (this matches Supabase's own hardening
-- guidance). The app calls increment_likes_count as the signed-in user
-- (src/app/social/page.tsx), so its authenticated grant is kept.
-- ============================================================

-- ------------------------------------------------------------
-- 1. SAFE: revoke client EXECUTE on handle_new_user. Rerunnable.
--    Trigger execution is unaffected (see header note).
-- ------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.handle_new_user()') IS NULL THEN
    RAISE NOTICE 'phase8: public.handle_new_user() not found under the expected signature; revoke skipped.';
  ELSE
    REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM anon, authenticated, public;
  END IF;
END $$;

-- ------------------------------------------------------------
-- 2. SAFE: revoke anon/public EXECUTE on increment_likes_count.
--    The authenticated grant stays: the app calls this RPC as the
--    signed-in user. Rerunnable.
-- ------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.increment_likes_count(uuid)') IS NULL THEN
    RAISE NOTICE 'phase8: public.increment_likes_count(uuid) not found under the expected signature; revoke skipped. If the live signature differs (e.g. bigint id), inspect with: SELECT p.proname, pg_get_function_arguments(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = ''public'' AND p.proname IN (''handle_new_user'', ''increment_likes_count'');';
  ELSE
    REVOKE EXECUTE ON FUNCTION public.increment_likes_count(uuid) FROM anon, public;
  END IF;
END $$;

-- ------------------------------------------------------------
-- 3. OWNER-REVIEWED: pin search_path on both functions. NOT applied
--    by this file. Apply only after the body review below.
--
--    Read-only review query (run in the SQL editor):
--
--      SELECT p.proname, pg_get_function_arguments(p.oid) AS args,
--             p.prosecdef AS security_definer, p.proconfig AS settings,
--             pg_get_functiondef(p.oid) AS body
--      FROM pg_proc p
--      JOIN pg_namespace n ON n.oid = p.pronamespace
--      WHERE n.nspname = 'public'
--        AND p.proname IN ('handle_new_user', 'increment_likes_count');
--
--    Confirm EVERY table reference in body is schema-qualified
--    (public.posts, public.profiles, ...). If yes, run:
--
--      ALTER FUNCTION public.handle_new_user() SET search_path = '';
--      ALTER FUNCTION public.increment_likes_count(uuid) SET search_path = '';
--
--    If NO (e.g. the live body matches the unqualified complete-schema-
--    update.sql variant with `UPDATE posts`), do NOT pin the path as is:
--    fix the body first with a single CREATE OR REPLACE FUNCTION that
--    schema-qualifies the references AND sets search_path in the same
--    statement, then re-verify. One statement avoids a broken window.
-- ------------------------------------------------------------
-- ALTER FUNCTION public.handle_new_user() SET search_path = '';
-- ALTER FUNCTION public.increment_likes_count(uuid) SET search_path = '';

-- ------------------------------------------------------------
-- 4. Verification (read-only). Expected: anon/authenticated grant on
--    handle_new_user = false; proconfig shows search_path=- only for
--    functions the owner pinned in section 3.
-- ------------------------------------------------------------
SELECT 'function grant check' AS check, jsonb_build_object(
  'handle_new_user_anon', has_function_privilege('anon', 'public.handle_new_user()', 'EXECUTE'),
  'handle_new_user_authenticated', has_function_privilege('authenticated', 'public.handle_new_user()', 'EXECUTE')
) AS result;

SELECT p.proname AS function_name,
       pg_get_function_arguments(p.oid) AS arguments,
       p.prosecdef AS security_definer,
       p.proconfig AS function_settings
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('handle_new_user', 'increment_likes_count');

-- ------------------------------------------------------------
-- 5. NOT FIXABLE FROM SQL (owner dashboard/config steps)
-- ------------------------------------------------------------
-- a. Leaked-password protection is DISABLED (security lint).
--    Owner step: Supabase Dashboard -> Authentication -> Policies ->
--    enable "Leaked password protection". No SQL equivalent.
-- b. RLS performance warnings (auth.uid() evaluated per row inside
--    policy predicates). Pattern for the next policy review:
--      USING ((select auth.uid()) = user_id)
--    instead of:
--      USING (auth.uid() = user_id)
--    Rewrite policies ONLY with the owner after listing the exact
--    warnings in Dashboard -> Database -> Lints; never blanket-replace.
-- c. notifications and quality_score_log are ABSENT on the live
--    database. complete-schema-update.sql / consolidated-database-
--    setup.sql create them for a FRESH project, and phase1's guarded
--    policy section now skips them. If the owner wants those features
--    live, create the two tables from the consolidated setup section
--    in a separate reviewed step; this file does not create tables.
