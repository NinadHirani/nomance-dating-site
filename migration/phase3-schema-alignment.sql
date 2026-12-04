-- ============================================================================
-- Phase 3: schema alignment + data integrity (resolves D5)
-- Author: Fo (Ninad's assistant), 4 Dec 2026. Reviewed-by-required.
--
-- PURPOSE
--   Supabase setup SQL drifted across two files:
--     migration/complete-realtime-setup.sql  defines events.host_id NOT NULL
--                                            and interest_rooms(icon, is_active)
--     migration/consolidated-database-setup.sql defines events.created_by
--                                            and interest_rooms(topic, invite_only, created_by)
--   The application writes `created_by` (src/app/events/page.tsx:336) and reads
--   rooms without creating them. Whichever setup file ran last defines the live
--   shape, so event creation breaks on the host_id variant.
--
-- WHAT THIS FILE DOES (all steps idempotent; safe to re-run)
--   1. Aligns `events` to the app contract: one ownership column, `created_by`.
--        - host_id only          -> renamed to created_by (data preserved)
--        - both columns          -> host_id copied into created_by, then
--                                   host_id DROPPED (see DESTRUCTIVE STEP note)
--        - created_by only       -> no-op
--      and recreates policies against created_by.
--   2. Unions `interest_rooms` to the superset of both shapes (no drops).
--   3. Adds the hot-path indexes the app's queries need.
--   4. Enables realtime for chat/feed tables on supabase_realtime, idempotently.
--   5. Prints a verification report (read-only).
--
-- IMPACT / RISK (for the owner's approval before running in production)
--   - The only destructive statement is `ALTER TABLE public.events DROP COLUMN host_id`
--     in the both-columns case, AFTER its values are copied into created_by.
--     Nothing else drops, deletes, or merges data. If you prefer keeping host_id,
--     comment out the marked block and the app contract is still satisfied.
--   - Renaming a column also renames nothing else; policies that reference
--     host_id by name are dropped and recreated against created_by.
--   - Run in the Supabase SQL editor (service role), preferably on a staging
--     branch first. Safe to run repeatedly: every statement is guarded.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Preflight: abort on anything this file does not expect
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.events') IS NULL THEN
    RAISE EXCEPTION 'preflight: public.events does not exist; run consolidated-database-setup.sql first';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Step 1: align `events` to the app contract (single ownership column)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_has_host    boolean;
  v_has_created boolean;
  v_orphan_rows int;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'host_id'
  ) INTO v_has_host;
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'created_by'
  ) INTO v_has_created;

  IF v_has_host AND NOT v_has_created THEN
    -- Policies referencing host_id must go before the rename.
    DROP POLICY IF EXISTS "Hosts can manage their events" ON public.events;
    ALTER TABLE public.events RENAME COLUMN host_id TO created_by;
    RAISE NOTICE 'events: host_id renamed to created_by (rows preserved)';

  ELSIF v_has_host AND v_has_created THEN
    -- Copy legacy host_id values where created_by is empty, then report any row
    -- that would lose its host entirely (host_id NULL and created_by NULL).
    UPDATE public.events
    SET created_by = host_id
    WHERE created_by IS NULL AND host_id IS NOT NULL;

    SELECT count(*) INTO v_orphan_rows
    FROM public.events WHERE created_by IS NULL;

    RAISE NOTICE 'events: % row(s) have no owner after reconciliation', v_orphan_rows;

    -- DESTRUCTIVE STEP (documented above). Comment out to keep host_id.
    DROP POLICY IF EXISTS "Hosts can manage their events" ON public.events;
    ALTER TABLE public.events DROP COLUMN host_id;
    RAISE NOTICE 'events: host_id dropped after backfill into created_by';

  ELSIF v_has_created THEN
    RAISE NOTICE 'events: already aligned to created_by';
  ELSE
    RAISE EXCEPTION 'preflight: events has neither host_id nor created_by; unexpected schema';
  END IF;
END $$;

-- Ensure every column the app and types expect on events exists.
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS event_type TEXT DEFAULT 'meetup';
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS location TEXT;
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS event_date TIMESTAMP;
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS max_participants INTEGER DEFAULT 20;
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS interest_tags TEXT[] DEFAULT '{}';
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();

-- Ownership policies for events, recreated idempotently.
DROP POLICY IF EXISTS "Anyone can read events" ON public.events;
CREATE POLICY "Anyone can read events" ON public.events FOR SELECT USING (true);
DROP POLICY IF EXISTS "Users can insert events" ON public.events;
CREATE POLICY "Users can insert events" ON public.events FOR INSERT WITH CHECK (auth.uid() = created_by);
DROP POLICY IF EXISTS "Users can update their events" ON public.events;
CREATE POLICY "Users can update their events" ON public.events
  FOR UPDATE USING (auth.uid() = created_by) WITH CHECK (auth.uid() = created_by);
DROP POLICY IF EXISTS "Users can delete their events" ON public.events;
CREATE POLICY "Users can delete their events" ON public.events FOR DELETE USING (auth.uid() = created_by);

-- ---------------------------------------------------------------------------
-- Step 2: union `interest_rooms` to the superset of both drifted shapes
-- ---------------------------------------------------------------------------
ALTER TABLE public.interest_rooms ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE public.interest_rooms ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.interest_rooms ADD COLUMN IF NOT EXISTS topic TEXT;
ALTER TABLE public.interest_rooms ADD COLUMN IF NOT EXISTS icon TEXT;
ALTER TABLE public.interest_rooms ADD COLUMN IF NOT EXISTS invite_only BOOLEAN DEFAULT false;
ALTER TABLE public.interest_rooms ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
ALTER TABLE public.interest_rooms ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE public.interest_rooms ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();

DROP POLICY IF EXISTS "Anyone can read rooms" ON public.interest_rooms;
CREATE POLICY "Anyone can read rooms" ON public.interest_rooms FOR SELECT USING (true);
DROP POLICY IF EXISTS "Users can create rooms" ON public.interest_rooms;
CREATE POLICY "Users can create rooms" ON public.interest_rooms FOR INSERT WITH CHECK (auth.uid() = created_by);
DROP POLICY IF EXISTS "Users can update their rooms" ON public.interest_rooms;
CREATE POLICY "Users can update their rooms" ON public.interest_rooms
  FOR UPDATE USING (auth.uid() = created_by) WITH CHECK (auth.uid() = created_by);

-- Membership tables (app inserts into both; keep app contract, idempotent)
ALTER TABLE public.event_participants ADD COLUMN IF NOT EXISTS event_id UUID REFERENCES public.events(id) ON DELETE CASCADE;
ALTER TABLE public.event_participants ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE public.event_participants ADD COLUMN IF NOT EXISTS joined_at TIMESTAMP DEFAULT NOW();
ALTER TABLE public.room_members ADD COLUMN IF NOT EXISTS room_id UUID REFERENCES public.interest_rooms(id) ON DELETE CASCADE;
ALTER TABLE public.room_members ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE public.room_members ADD COLUMN IF NOT EXISTS joined_at TIMESTAMP DEFAULT NOW();

-- ---------------------------------------------------------------------------
-- Step 3: hot-path indexes (idempotent)
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_events_created_by ON public.events(created_by);
CREATE INDEX IF NOT EXISTS idx_interest_rooms_created_by ON public.interest_rooms(created_by);
CREATE INDEX IF NOT EXISTS idx_event_participants_event ON public.event_participants(event_id);
CREATE INDEX IF NOT EXISTS idx_event_participants_user ON public.event_participants(user_id);
CREATE INDEX IF NOT EXISTS idx_room_members_room ON public.room_members(room_id);
CREATE INDEX IF NOT EXISTS idx_room_members_user ON public.room_members(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_match_created ON public.messages(match_id, created_at);
CREATE INDEX IF NOT EXISTS idx_posts_user_created ON public.posts(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_stories_user_created ON public.stories(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON public.notifications(user_id, created_at);

-- ---------------------------------------------------------------------------
-- Step 4: realtime publication, idempotent
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    CREATE PUBLICATION supabase_realtime;
    RAISE NOTICE 'created supabase_realtime publication';
  END IF;
  FOREACH v_tbl IN ARRAY ARRAY['messages', 'matches', 'posts', 'stories'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = v_tbl
    ) THEN
      IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_tbl);
        RAISE NOTICE 'realtime: added public.%', v_tbl;
      END IF;
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Step 5: verification report (read-only)
-- ---------------------------------------------------------------------------
SELECT 'events ownership columns' AS check, jsonb_build_object(
  'host_id_exists',  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='events' AND column_name='host_id'),
  'created_by_exists', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='events' AND column_name='created_by'),
  'events_total', (SELECT count(*) FROM public.events),
  'events_without_owner', (SELECT count(*) FROM public.events WHERE created_by IS NULL)
) AS result;
SELECT 'interest_rooms columns' AS check, jsonb_build_object(
  'topic', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='interest_rooms' AND column_name='topic'),
  'invite_only', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='interest_rooms' AND column_name='invite_only'),
  'created_by', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='interest_rooms' AND column_name='created_by')
) AS result;
SELECT 'realtime publication' AS check, jsonb_agg(tablename) AS result
FROM pg_publication_tables WHERE pubname = 'supabase_realtime';
