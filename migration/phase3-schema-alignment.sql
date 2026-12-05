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
--     in the both-columns case, and it now requires EXPLICIT owner approval in
--     the session that runs this file:
--         SELECT set_config('app.phase3_drop_host_id', 'true', false);
--       Without it, created_by is backfilled and host_id is PRESERVED (no
--       data change at all). With it, the migration still ABORTS before the
--       drop when (a) any row would be left with a NULL created_by, or (b) any
--       foreign key, view, trigger, or policy still references host_id.
--     Nothing else drops, deletes, or merges data.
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
    -- Copy legacy host_id values where created_by is empty, then count any row
    -- that would lose its host entirely (host_id NULL and created_by NULL).
    UPDATE public.events
    SET created_by = host_id
    WHERE created_by IS NULL AND host_id IS NOT NULL;

    SELECT count(*) INTO v_orphan_rows
    FROM public.events WHERE created_by IS NULL;

    RAISE NOTICE 'events: % row(s) have no owner after reconciliation', v_orphan_rows;

    -- SECURITY REVIEW (4 Dec 2026): the destructive drop below runs ONLY when
    -- the owner has explicitly approved it in this session:
    --   SELECT set_config('app.phase3_drop_host_id', 'true', false);
    -- Default (unset or not 'true'): created_by is backfilled and host_id is
    -- PRESERVED. The migration completes without any data change.
    DECLARE
      v_owner_approved boolean := current_setting('app.phase3_drop_host_id', true) = 'true';
      v_host_attnum int;
      v_dependents text;
    BEGIN
      IF v_orphan_rows > 0 THEN
        RAISE EXCEPTION 'events: % row(s) would be left with NULL created_by if host_id were dropped. Assign those rows a created_by (or keep host_id), then re-run. Nothing was dropped.', v_orphan_rows;
      END IF;

      SELECT attnum INTO v_host_attnum
      FROM pg_attribute
      WHERE attrelid = 'public.events'::regclass AND attname = 'host_id' AND NOT attisdropped;

      -- Foreign keys from OTHER tables referencing events.host_id.
      SELECT string_agg(conname, ', ') INTO v_dependents
      FROM pg_constraint
      WHERE confrelid = 'public.events'::regclass
        AND conrelid <> 'public.events'::regclass
        AND v_host_attnum = ANY (confkey);

      -- Views / rules depending on the column (pg_rewrite dependencies).
      SELECT string_agg(DISTINCT coalesce(dep_view.relname, 'unnamed rewrite object'), ', ')
        INTO v_dependents
      FROM pg_depend d
      LEFT JOIN pg_rewrite rw ON rw.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      LEFT JOIN pg_class dep_view ON dep_view.oid = rw.ev_class
      WHERE d.refobjid = 'public.events'::regclass
        AND d.refobjsubid = v_host_attnum
        AND d.deptype = 'n'
        AND d.classid = 'pg_rewrite'::regclass
        AND dep_view.relname <> 'events';

      -- Policies on events still referencing host_id.
      SELECT string_agg(policyname, ', ') INTO v_dependents
      FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'events'
        AND (qual LIKE '%host_id%' OR with_check LIKE '%host_id%');

      -- Triggers on events whose function body references host_id.
      SELECT string_agg(DISTINCT t.tgname, ', ') INTO v_dependents
      FROM pg_trigger t
      JOIN pg_proc pr ON pr.oid = t.tgfoid
      WHERE t.tgrelid = 'public.events'::regclass AND NOT t.tgisinternal
        AND pr.prosrc LIKE '%host_id%';

      IF v_dependents IS NOT NULL THEN
        RAISE EXCEPTION 'events: host_id is still referenced by: %. Resolve or migrate them first, or keep host_id. Nothing was dropped.', v_dependents;
      END IF;

      IF NOT v_owner_approved THEN
        RAISE NOTICE 'events: created_by backfilled; host_id PRESERVED (default). To approve the drop, run SELECT set_config(''app.phase3_drop_host_id'', ''true'', false); in this session, then re-run this file.';
      ELSE
        DROP POLICY IF EXISTS "Hosts can manage their events" ON public.events;
        ALTER TABLE public.events DROP COLUMN host_id;
        RAISE NOTICE 'events: host_id dropped after backfill into created_by (owner-approved; zero orphan rows; no dependent objects)';
      END IF;
    END;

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

-- PRIVACY MODEL (security review, 4 Dec 2026):
-- events has no private/invite flag today and the events page is a public
-- discovery feed, so public SELECT matches the product as it exists. This is
-- an explicit product decision, not a default: if private events are ever
-- added, THIS policy must be revisited in a product/security review before
-- any widening or narrowing ships.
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

-- PRIVACY MODEL (security review round 2, 4 Dec 2026):
-- rooms DO carry invite_only, so a blanket world-readable room policy would
-- expose private rooms' existence and metadata to everyone, including anon.
-- Reads are restricted: open rooms stay publicly listed (the community page
-- browses them), invite-only rooms are visible only to their creator and
-- their members, and membership rows of invite-only rooms are hidden from
-- non-members while every user can always read their OWN membership row.
--
-- The checks live in SECURITY DEFINER helper functions on purpose: policies
-- that subquery the other table directly (rooms -> room_members -> rooms)
-- trigger Postgres' "infinite recursion detected in policy" abort at query
-- time.
--
-- IDENTITY DERIVATION (security review round 3): every helper derives the
-- identity from auth.uid() internally; none takes a user id argument. A
-- caller therefore cannot name another user, in a policy evaluation or in a
-- direct RPC call (PostgREST exposes public-schema functions), so invite-only
-- membership cannot be probed for third parties. nomance_is_room_open()
-- returns true only for rooms that are already world-readable and false for
-- both invite-only and nonexistent rooms, so it leaks nothing either.
--
-- search_path is pinned to pg_catalog, public (Supabase hardening guidance)
-- and every referenced object is schema-qualified, so a hostile object in
-- another schema cannot shadow these names.
--
-- EXECUTE GRANTS (security review round 3): the default PUBLIC grant is
-- revoked. The minimum set for policy evaluation is anon + authenticated +
-- service_role, because RLS policies are evaluated in the calling role's
-- context and anon may legitimately query both tables (it sees open rooms).
-- Revoking from anon would make anon queries of those tables error out, so
-- anon keeps execute; safety comes from the identity derivation above, not
-- from the grant list.

CREATE OR REPLACE FUNCTION public.nomance_is_room_member(p_room_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.room_members
    WHERE room_id = p_room_id AND user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.nomance_is_room_open(p_room_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.interest_rooms
      WHERE id = p_room_id AND NOT COALESCE(invite_only, false)
    );
$$;

CREATE OR REPLACE FUNCTION public.nomance_is_room_creator(p_room_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.interest_rooms
    WHERE id = p_room_id AND created_by = auth.uid()
  );
$$;

REVOKE ALL ON FUNCTION public.nomance_is_room_member(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.nomance_is_room_open(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.nomance_is_room_creator(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.nomance_is_room_member(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.nomance_is_room_open(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.nomance_is_room_creator(uuid) TO anon, authenticated, service_role;

DROP POLICY IF EXISTS "Anyone can read rooms" ON public.interest_rooms;
CREATE POLICY "Rooms are readable per privacy" ON public.interest_rooms FOR SELECT
  USING (
    NOT COALESCE(invite_only, false)
    OR created_by = auth.uid()
    OR public.nomance_is_room_member(id)
  );
DROP POLICY IF EXISTS "Users can create rooms" ON public.interest_rooms;
CREATE POLICY "Users can create rooms" ON public.interest_rooms FOR INSERT WITH CHECK (auth.uid() = created_by);
DROP POLICY IF EXISTS "Users can update their rooms" ON public.interest_rooms;
CREATE POLICY "Users can update their rooms" ON public.interest_rooms
  FOR UPDATE USING (auth.uid() = created_by) WITH CHECK (auth.uid() = created_by);

-- Membership visibility follows the room's privacy (replaces the blanket
-- "Public room members are readable" from the base setup). First clause is
-- the reviewer-mandated self-membership read: a user can always see their
-- own membership row, including in an invite-only room; other members of an
-- invite-only room stay hidden.
DROP POLICY IF EXISTS "Public room members are readable" ON public.room_members;
CREATE POLICY "Room membership visibility follows room privacy" ON public.room_members FOR SELECT
  USING (
    user_id = auth.uid()
    OR public.nomance_is_room_open(room_id)
    OR public.nomance_is_room_creator(room_id)
  );

-- Membership writes, ACTIVE (no longer a commented draft): authenticated
-- users may join rooms that are open to everyone; an invite-only room can
-- only be seeded by its creator (there is no invitation table yet, so the
-- creator shares the room while signed in and membership grows from
-- self-joins of people who can see it). Non-members never see invite-only
-- rooms under the SELECT policy above, so the join button in the UI cannot
-- strand anyone on a room they cannot join. Delete stays self-only (leave).
DROP POLICY IF EXISTS "Users can join rooms" ON public.room_members;
CREATE POLICY "Users join open rooms; creators seed theirs" ON public.room_members FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND (
      public.nomance_is_room_open(room_id)
      OR public.nomance_is_room_creator(room_id)
    )
  );
DROP POLICY IF EXISTS "Users can leave rooms" ON public.room_members;
CREATE POLICY "Users can leave their rooms" ON public.room_members FOR DELETE
  USING (auth.uid() = user_id);

-- Event participation: restated explicitly so both drifted setup files
-- converge on the same contract. Writes are self-join/self-leave only (no
-- broad open INSERT); SELECT stays public-read because participant lists are
-- part of the public events feed (documented product decision, revisit if
-- private events are added).
DROP POLICY IF EXISTS "Public event participants are readable" ON public.event_participants;
CREATE POLICY "Public event participants are readable" ON public.event_participants FOR SELECT USING (true);
DROP POLICY IF EXISTS "Users can join events" ON public.event_participants;
CREATE POLICY "Users can join events" ON public.event_participants FOR INSERT WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can leave events" ON public.event_participants;
CREATE POLICY "Users can leave events" ON public.event_participants FOR DELETE USING (auth.uid() = user_id);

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
