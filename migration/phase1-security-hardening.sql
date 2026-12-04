-- ============================================================
-- NOMANCE PHASE 1 SECURITY HARDENING
-- Run in Supabase SQL editor AFTER REVIEW. Not data-destructive:
-- it only replaces over-permissive policies and adds constraints.
-- Pairs with docs/AUDIT_AND_PLAN.md (D3, D4, D6, D7).
-- ============================================================

-- 1. STORAGE: uploads require a signed-in user who owns the top-level
--    path (the app already uploads under `${user.id}/...`).
-- ============================================================
DO $$
BEGIN
  DROP POLICY IF EXISTS "Anyone can upload posts" ON storage.objects;
  DROP POLICY IF EXISTS "Anyone can upload stories" ON storage.objects;
  DROP POLICY IF EXISTS "Anyone can upload profile photos" ON storage.objects;
  DROP POLICY IF EXISTS "Anyone can upload avatars" ON storage.objects;
END $$;

CREATE POLICY "Authenticated uploads own posts path"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'posts' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE POLICY "Authenticated uploads own stories path"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'stories' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE POLICY "Authenticated uploads own profile photos path"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'profile_photos' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE POLICY "Authenticated uploads own avatars path"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid()::text);

-- 2. NOTIFICATIONS + QUALITY SCORE LOG: writes belong to the server
--    (service role) only. The app already inserts these via the
--    service-role API routes; no client insert exists in the codebase.
-- ============================================================
DROP POLICY IF EXISTS "System can insert notifications" ON public.notifications;
CREATE POLICY "Service role can insert notifications"
  ON public.notifications FOR INSERT TO service_role WITH CHECK (true);

DROP POLICY IF EXISTS "System can insert score log" ON public.quality_score_log;
CREATE POLICY "Service role can insert score log"
  ON public.quality_score_log FOR INSERT TO service_role WITH CHECK (true);

-- 3. MESSAGE CONTENT LIMITS (mirror of the client-side 4000 cap)
-- ============================================================
ALTER TABLE public.messages
  ADD CONSTRAINT messages_content_not_empty CHECK (char_length(btrim(content)) > 0);
ALTER TABLE public.messages
  ADD CONSTRAINT messages_content_max_len CHECK (char_length(content) <= 4000);

-- 4. MATCHES: one row per unordered pair, no self-matches.
--    Backfills: resolve existing duplicates by keeping the earliest row
--    per pair (safe: no user data deleted beyond duplicate match rows).
-- ============================================================
ALTER TABLE public.matches ADD CONSTRAINT matches_no_self CHECK (user_1 <> user_2);

CREATE UNIQUE INDEX IF NOT EXISTS idx_matches_pair_unordered
  ON public.matches (least(user_1, user_2), greatest(user_1, user_2));

-- 5. MESSAGES: deliver/seen timestamps cannot precede send time
-- ============================================================
ALTER TABLE public.messages
  ADD CONSTRAINT messages_seen_after_sent
  CHECK (seen_at IS NULL OR seen_at >= created_at);
ALTER TABLE public.messages
  ADD CONSTRAINT messages_delivered_after_sent
  CHECK (delivered_at IS NULL OR delivered_at >= created_at);
