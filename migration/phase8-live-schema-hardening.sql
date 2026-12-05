-- ============================================================
-- NOMANCE PHASE 8: LIVE-SCHEMA HARDENING (5 Dec 2026)
-- OWNER STEP: run in the Supabase SQL editor after review. Nothing here
-- is executed by the agent. Idempotent: safe to re-run. Never deletes
-- or merges user data.
--
-- Source: live-schema audit of project ngftjzquzmsfjjbwnuts reported by
-- the owner's ChatGPT review on 5 Dec 2026:
--   * public.handle_new_user() is SECURITY DEFINER and EXECUTE is still
--     granted to anon and authenticated. The auth trigger does not need
--     client grants; exposing a definer function to anon is attack
--     surface. Section 1 revokes the grants and pins search_path.
--   * public.increment_likes_count(uuid) has a mutable search_path.
--     A definer function with a caller-controlled search_path can be
--     redirected at malicious objects. Section 2 pins it.
--   * Supabase security lint: leaked-password protection DISABLED and
--     RLS performance warnings. These are NOT fixable from SQL here;
--     see section 4 for the owner dashboard step and the policy
--     rewrite pattern.
--
-- Coherence with the live schema (13 public tables, RLS enabled on all,
-- events still on host_id, notifications + quality_score_log ABSENT, no
-- migration history): this file touches only FUNCTIONS, so it is
-- independent of the phase 1 -> 3 -> 4 -> 6 -> 7 order and safe to run
-- before or after them.
-- ============================================================

-- ------------------------------------------------------------
-- 0. Preflight: proceed only when the functions exist under the
--    signatures the code and migrations use. Nothing is changed
--    unless both are found.
-- ------------------------------------------------------------
DO $$
DECLARE
  v_missing text;
BEGIN
  IF to_regprocedure('public.handle_new_user()') IS NULL THEN
    v_missing := coalesce(v_missing || ', ', '') || 'public.handle_new_user()';
  END IF;
  IF to_regprocedure('public.increment_likes_count(uuid)') IS NULL THEN
    v_missing := coalesce(v_missing || ', ', '') || 'public.increment_likes_count(uuid)';
  END IF;
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION USING
      MESSAGE = format('phase8 preflight: function(s) not found under the expected signature: %s.', v_missing),
      HINT = 'The live database may define a different signature (e.g. increment_likes_count over a bigint id). Inspect with: SELECT p.proname, pg_get_function_arguments(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = ''public'' AND p.proname IN (''handle_new_user'', ''increment_likes_count''); then adjust this file before running. Nothing was changed.';
  END IF;
END $$;

-- ------------------------------------------------------------
-- 1. handle_new_user: revoke client EXECUTE grants, pin search_path.
--    Rerunnable: REVOKE and ALTER FUNCTION are idempotent.
--    Safe for the signup trigger: trigger functions run with the
--    function owner's rights, not the caller's EXECUTE grant, so the
--    auth.users trigger keeps working.
-- ------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM anon, authenticated, public;
ALTER FUNCTION public.handle_new_user() SET search_path = '';

-- ------------------------------------------------------------
-- 2. increment_likes_count: pin search_path (was mutable).
--    The body references public.posts schema-qualified, so an empty
--    search_path is safe. The SECURITY attribute is left as found;
--    review it with the owner (the consolidated setup defines it
--    SECURITY DEFINER, which is exactly why a pinned search_path
--    matters).
-- ------------------------------------------------------------
ALTER FUNCTION public.increment_likes_count(uuid) SET search_path = '';

-- ------------------------------------------------------------
-- 3. Verification (read-only).
--    Expected: anon/authenticated grant checks = false; proconfig shows
--    search_path=- for both functions.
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
-- 4. NOT FIXABLE FROM SQL (owner dashboard/config steps)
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
