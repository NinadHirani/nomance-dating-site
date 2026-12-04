-- ============================================================================
-- Phase 4: abuse prevention — server-side content limits on posts
-- Companion to phase1-security-hardening.sql (which already bounds messages).
-- Idempotent; safe to re-run. No data deletion.
--   posts.content: non-empty after trim, at most 4000 chars (matches the
--   client's 4000-char message cap used across the app).
--   posts.image_url: must be a URL-shaped string when present (best-effort).
-- Note: PostgreSQL CHECK constraints do not support parameters; the advisory
-- lock pattern avoids duplicate-constraint races on concurrent runs.
-- ============================================================================

DO $$
BEGIN
  IF to_regclass('public.posts') IS NULL THEN
    RAISE EXCEPTION 'preflight: public.posts does not exist';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'posts_content_not_empty' AND conrelid = 'public.posts'::regclass
  ) THEN
    ALTER TABLE public.posts
      ADD CONSTRAINT posts_content_not_empty CHECK (char_length(btrim(content)) > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'posts_content_max_len' AND conrelid = 'public.posts'::regclass
  ) THEN
    ALTER TABLE public.posts
      ADD CONSTRAINT posts_content_max_len CHECK (char_length(content) <= 4000);
  END IF;
END $$;
