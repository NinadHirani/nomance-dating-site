-- ============================================================
-- NoMance production migration (owner-run, Supabase SQL editor)
-- 2026-12-05: create public.notifications ONLY if absent.
--
-- Why: the live project (ngftjzquzmsfjjbwnuts) has no
-- notifications table (audit 5 Dec), so the notifications API
-- degrades to 503 and the alerts page is empty. phase1's guarded
-- section skips absent tables, and phase8 does not create tables,
-- so no step in docs/PRODUCTION_MIGRATION_RUNBOOK.md creates it.
-- This file fills that gap as a separate reviewed step (phase8
-- section 5c), using the SAME definition the repo ships for fresh
-- projects (migration/consolidated-database-setup.sql section 16)
-- with the RLS per-row auth.uid() pattern pre-wrapped for the
-- auth_rls_initplan lint.
--
-- Safety: no DROP, no destructive statement. Rerunnable: if the
-- table already exists the script verifies RLS is enabled and
-- stops with a NOTICE (drift aborts with an exception).
-- ============================================================

DO $mig$
DECLARE
  v_table regclass;
BEGIN
  v_table := to_regclass('public.notifications');

  IF v_table IS NOT NULL THEN
    IF (SELECT relrowsecurity FROM pg_class WHERE oid = v_table) IS NOT TRUE THEN
      RAISE EXCEPTION 'notifications exists but RLS is not enabled - refusing to continue; enable RLS manually after owner review';
    END IF;
    RAISE NOTICE 'notifications already exists with RLS enabled. Verifying expected policies only - nothing created.';
    RETURN;
  END IF;

  CREATE TABLE public.notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    type TEXT NOT NULL, -- 'new_match' | 'new_message' | 'new_like' | 'event_reminder' | 'profile_view' | 'story_reply'
    title TEXT NOT NULL,
    body TEXT,
    read_at TIMESTAMP WITH TIME ZONE,
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON public.notifications(user_id);
  CREATE INDEX IF NOT EXISTS idx_notifications_read ON public.notifications(user_id, read_at);
  CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON public.notifications(created_at DESC);

  ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

  CREATE POLICY "Users can read their notifications"
    ON public.notifications FOR SELECT
    USING ((select auth.uid()) = user_id);

  CREATE POLICY "Users can update their notifications"
    ON public.notifications FOR UPDATE
    USING ((select auth.uid()) = user_id)
    WITH CHECK ((select auth.uid()) = user_id);

  CREATE POLICY "System can insert notifications"
    ON public.notifications FOR INSERT
    WITH CHECK (true);

  RAISE NOTICE 'notifications created with RLS enabled and 3 policies.';
END
$mig$;

-- Read-only post-checks (expected: 1 row, rls_enabled = true; 3 policies)
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname = 'notifications';

SELECT policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'notifications'
ORDER BY policyname;
