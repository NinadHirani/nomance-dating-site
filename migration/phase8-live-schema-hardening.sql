-- ============================================================
-- NOMANCE PHASE 8: LIVE-SCHEMA HARDENING (v3, 5 Dec 2026)
-- OWNER STEP: run in the Supabase SQL editor after review. Nothing here
-- is executed by the agent. Idempotent: safe to re-run. Never deletes
-- or merges user data.
--
-- v3 change (5 Dec 2026, after the owner's DIRECT live inspection of
-- both functions): the search_path pins are now APPLIED by this file,
-- behind an exact signature + definition preflight:
--   * public.handle_new_user(): SECURITY DEFINER, body inserts only
--     INTO public.profiles (schema-qualified), proconfig
--     search_path=public, EXECUTE granted to PUBLIC/anon/authenticated/
--     service_role. Trigger auth.users AFTER INSERT on_auth_user_created
--     exists and executes it.
--   * public.increment_likes_count(uuid): SECURITY INVOKER, body only
--     UPDATE public.posts (schema-qualified), proconfig null, same ACLs.
-- Both bodies are fully schema-qualified, so search_path='' is
-- body-safe. The preflight below ABORTS before any ALTER if the live
-- definitions no longer match what was audited (different SECURITY
-- attribute, unqualified body, or missing signup trigger).
--
-- Still true from v2: the REVOKE on handle_new_user does not break the
-- signup trigger (PostgreSQL checks EXECUTE on a trigger function when
-- the trigger is CREATED, not on every firing). The app calls
-- increment_likes_count as the signed-in user
-- (src/app/social/page.tsx), so its authenticated grant is kept.
-- ============================================================

-- ------------------------------------------------------------
-- 3a. PREFLIGHT (v3): exact signatures, audited definitions, trigger.
--     Read-only checks; ABORTS the run before any REVOKE/ALTER if the
--     live database no longer matches the audited state.
-- ------------------------------------------------------------
DO $$
DECLARE
  v_hnu record;
  v_ilc record;
  v_trigger boolean;
  v_problem text := '';
BEGIN
  SELECT p.prosecdef, proconfig, lower(pg_get_functiondef(p.oid)) AS body
    INTO v_hnu
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'handle_new_user'
    AND pg_get_function_arguments(p.oid) = '';

  IF v_hnu IS NULL THEN
    v_problem := v_problem || 'handle_new_user() not found with the exact signature public.handle_new_user(); ';
  ELSE
    IF v_hnu.prosecdef IS NOT TRUE THEN
      v_problem := v_problem || 'handle_new_user() is no longer SECURITY DEFINER; ';
    END IF;
    IF position('insert into public.profiles' in v_hnu.body) = 0 THEN
      v_problem := v_problem || 'handle_new_user() body no longer inserts into public.profiles (schema-qualified); ';
    END IF;
    IF position('into profiles' in v_hnu.body) <> 0
       AND position('into public.profiles' in v_hnu.body) = 0 THEN
      v_problem := v_problem || 'handle_new_user() body contains an unqualified profiles insert; ';
    END IF;
  END IF;

  SELECT p.prosecdef, proconfig, lower(pg_get_functiondef(p.oid)) AS body
    INTO v_ilc
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'increment_likes_count'
    AND pg_get_function_arguments(p.oid) = 'uuid';

  IF v_ilc IS NULL THEN
    v_problem := v_problem || 'increment_likes_count(uuid) not found with the exact argument signature; ';
  ELSE
    IF v_ilc.prosecdef IS NOT FALSE THEN
      v_problem := v_problem || 'increment_likes_count(uuid) is no longer SECURITY INVOKER; ';
    END IF;
    IF position('update public.posts' in v_ilc.body) = 0 THEN
      v_problem := v_problem || 'increment_likes_count(uuid) body no longer updates public.posts (schema-qualified); ';
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'on_auth_user_created'
      AND tgrelid = 'auth.users'::regclass
      AND NOT tgisinternal
  ) INTO v_trigger;

  IF NOT v_trigger THEN
    v_problem := v_problem || 'auth trigger on_auth_user_created on auth.users not found; ';
  END IF;

  IF v_problem <> '' THEN
    RAISE EXCEPTION USING
      MESSAGE = 'phase8 preflight failed: the live functions no longer match the audited definitions.',
      DETAIL = v_problem,
      HINT = 'Compare the live definitions with the audit (docs/LIVE_SCHEMA_AUDIT_2026-12-05.md) and reconcile with the owner before applying search_path pins. Nothing was changed.';
  END IF;
END $$;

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
-- 3b. SEARCH_PATH PINS (v3: applied, guarded by preflight 3a).
--     Both live bodies were verified schema-qualified on 5 Dec 2026
--     (handle_new_user: only INSERT INTO public.profiles;
--     increment_likes_count: only UPDATE public.posts), so an empty
--     search_path is body-safe. Rerunnable.
--
--     Manual review query, kept for reference:
--
--       SELECT p.proname, pg_get_function_arguments(p.oid) AS args,
--              p.prosecdef AS security_definer, p.proconfig AS settings,
--              pg_get_functiondef(p.oid) AS body
--       FROM pg_proc p
--       JOIN pg_namespace n ON n.oid = p.pronamespace
--       WHERE n.nspname = 'public'
--         AND p.proname IN ('handle_new_user', 'increment_likes_count');
-- ------------------------------------------------------------
ALTER FUNCTION public.handle_new_user() SET search_path = '';
ALTER FUNCTION public.increment_likes_count(uuid) SET search_path = '';

-- ------------------------------------------------------------
-- 4. Verification (read-only). Expected after v3:
--    handle_new_user: anon/authenticated EXECUTE = false; proconfig
--      shows search_path=- (empty).
--    increment_likes_count: anon EXECUTE = false, authenticated = true;
--      proconfig shows search_path=- (empty).
-- ------------------------------------------------------------
SELECT 'function grant check' AS check, jsonb_build_object(
  'handle_new_user_anon', has_function_privilege('anon', 'public.handle_new_user()', 'EXECUTE'),
  'handle_new_user_authenticated', has_function_privilege('authenticated', 'public.handle_new_user()', 'EXECUTE'),
  'increment_likes_count_anon', has_function_privilege('anon', 'public.increment_likes_count(uuid)', 'EXECUTE'),
  'increment_likes_count_authenticated', has_function_privilege('authenticated', 'public.increment_likes_count(uuid)', 'EXECUTE')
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
