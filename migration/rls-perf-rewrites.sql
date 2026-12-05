-- ============================================================
-- NoMance RLS performance rewrites (owner-run, Supabase SQL editor)
-- 2026-12-05: wrap bare per-row auth.uid() calls as (select auth.uid())
--
-- Targets the Supabase lint auth_rls_initplan: auth.uid() is
-- STABLE, not IMMUTABLE, so per-row evaluation defeats initplan
-- caching. The rewrite changes NOTHING semantic: the same boolean
-- expression, evaluated once per statement instead of per row.
--
-- NEVER blanket-replace: Step A is read-only and lists exactly
-- what Step B would touch. Step B only rewrites a policy when its
-- stored expression contains a bare auth.uid() call that is not
-- already inside a (select ...) wrapper, and it rewrites each
-- clause separately so a policy with only USING (or only
-- WITH CHECK) keeps exactly that shape. Other predicates, roles
-- and commands are preserved verbatim by pg_get_expr round-trip.
--
-- Wrapped detection is whitespace/case-insensitive: pg_get_expr renders
-- an already-rewritten clause in more than one shape depending on the
-- Postgres version ("(select auth.uid())", "( SELECT auth.uid() AS
-- uid)", ...), so the guard compares on a flattened copy instead of a
-- literal LIKE on one rendering.
-- Run Step A first; review the list against Dashboard -> Database
-- -> Lints; only then set the apply flag and run Step B.
-- ============================================================

-- ------------------------------------------------------------
-- Step A: REPORT (read-only). Run this and paste the output
-- into the review before applying anything.
-- ------------------------------------------------------------
WITH policies AS (
  SELECT schemaname, tablename, policyname, cmd, roles,
         pg_get_expr(qual, pol.oid) AS qual_expr,
         pg_get_expr(pol.with_check, pol.oid) AS with_check_expr,
         pol.oid
  FROM pg_policies pol
  WHERE schemaname = 'public'
)
SELECT schemaname, tablename, policyname, cmd, roles,
       qual_expr, with_check_expr,
       (qual_expr LIKE '%auth.uid()%'
          AND position('(selectauth.uid()' in lower(regexp_replace(qual_expr, '\\s+', '', 'g'))) = 0) AS qual_would_rewrite,
       (with_check_expr LIKE '%auth.uid()%'
          AND position('(selectauth.uid()' in lower(regexp_replace(with_check_expr, '\\s+', '', 'g'))) = 0) AS with_check_would_rewrite
FROM policies
ORDER BY tablename, policyname;

-- ------------------------------------------------------------
-- Step B: APPLY (gated). Default is report-only and it ABORTS.
-- To apply, first run:
--   select set_config('app.rls_apply', 'true', false);
-- in the same session, then run this block.
-- ------------------------------------------------------------
DO $mig$
DECLARE
  pol record;
  new_qual text;
  new_check text;
  v_flat text;
  changed int := 0;
BEGIN
  IF coalesce(current_setting('app.rls_apply', true), '') <> 'true' THEN
    RAISE EXCEPTION 'apply flag not set - nothing changed. Run the Step A listing first; when reviewed, set_config(''app.rls_apply'',''true'',false) in this session and rerun this block.';
  END IF;

  FOR pol IN
    SELECT schemaname, tablename, policyname, cmd,
           qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
  LOOP
    IF pol.qual IS NOT NULL THEN
      new_qual := pg_get_expr(pol.qual, pol.oid);
      IF new_qual LIKE '%auth.uid()%' THEN
        v_flat := lower(regexp_replace(new_qual, '\\s+', '', 'g'));
        IF position('(selectauth.uid()' in v_flat) > 0 THEN
          -- Already wrapped (any pg_get_expr rendering). Left untouched;
          -- a mixed policy (wrapped AND bare occurrences) is skipped for
          -- manual review rather than rewritten blind.
          RAISE NOTICE 'already wrapped or mixed, skipped: %.% "%"', pol.tablename, pol.policyname, new_qual;
        ELSE
          new_qual := replace(new_qual, 'auth.uid()', '(select auth.uid())');
          EXECUTE format(
            'ALTER POLICY %I ON %I.%I USING (%s)',
            pol.policyname, pol.schemaname, pol.tablename, new_qual
          );
          changed := changed + 1;
          RAISE NOTICE 'rewrote qual: %.% "%"', pol.tablename, pol.policyname, new_qual;
        END IF;
      END IF;
    END IF;

    IF pol.with_check IS NOT NULL THEN
      new_check := pg_get_expr(pol.with_check, pol.oid);
      IF new_check LIKE '%auth.uid()%' THEN
        v_flat := lower(regexp_replace(new_check, '\\s+', '', 'g'));
        IF position('(selectauth.uid()' in v_flat) > 0 THEN
          RAISE NOTICE 'already wrapped or mixed, skipped: %.% "%"', pol.tablename, pol.policyname, new_check;
        ELSE
          new_check := replace(new_check, 'auth.uid()', '(select auth.uid())');
          EXECUTE format(
            'ALTER POLICY %I ON %I.%I WITH CHECK (%s)',
            pol.policyname, pol.schemaname, pol.tablename, new_check
          );
          changed := changed + 1;
          RAISE NOTICE 'rewrote with_check: %.% "%"', pol.tablename, pol.policyname, new_check;
        END IF;
      END IF;
    END IF;
  END LOOP;

  RAISE NOTICE 'done: % clause(s) rewritten, % policy clause(s) already wrapped or not applicable.', changed,
    (SELECT count(*) FROM pg_policies WHERE schemaname = 'public'
      AND ((qual IS NOT NULL AND position('(selectauth.uid()' in lower(regexp_replace(pg_get_expr(qual, oid), '\\s+', '', 'g'))) > 0)
        OR (with_check IS NOT NULL AND position('(selectauth.uid()' in lower(regexp_replace(pg_get_expr(with_check, oid), '\\s+', '', 'g'))) > 0))));
END
$mig$;
