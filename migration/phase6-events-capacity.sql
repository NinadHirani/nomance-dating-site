-- Phase 6 (4 Dec 2026): atomic event capacity + host-membership integrity.
-- OWNER STEP: run in the Supabase SQL editor after review. Nothing here is
-- executed by the agent. Idempotent: safe to re-run.
--
-- What this closes (Phase 6 review round):
--   * participant counts were computed nowhere server-side and the host was
--     never inserted into event_participants, so counts were stale/0 and full
--     events could still be joined from the client;
--   * capacity was enforced only client-side, so two concurrent joins could
--     overbook the last seat.
--
-- Safety notes (final review round):
--   * Section 0 is a READ-ONLY duplicate preflight. If event_participants
--     already contains duplicate (event_id, user_id) rows, the UNIQUE
--     constraint in section 1 would abort the migration mid-way with a raw
--     constraint error and no remediation context. The preflight instead
--     raises ONE actionable exception (group counts + sample event/user ids)
--     BEFORE any schema change, and deletes/merges nothing: de-duplication
--     is a deliberate owner decision. A matching read-only review query is
--     provided for manual inspection.
--   * Inside join_event, the existing-membership check runs BEFORE the
--     capacity check, so a repeated call for an already-joined user is an
--     idempotent no-op success even when the event is full. The UNIQUE
--     constraint remains the final race guard for truly concurrent inserts.
--   * The function refuses unauthenticated callers and is revoked from
--     anon/public; SECURITY DEFINER exists only so the capacity check and
--     insert are one atomic step under the row lock.

-- ---------------------------------------------------------------------------
-- 0. Duplicate preflight (runs first, raises before ANY schema change)
-- ---------------------------------------------------------------------------
-- Companion read-only review query (run manually any time, changes nothing):
--
--   SELECT event_id, user_id, count(*) AS duplicate_rows
--   FROM public.event_participants
--   GROUP BY event_id, user_id
--   HAVING count(*) > 1
--   ORDER BY duplicate_rows DESC
--   LIMIT 50;
--
-- ---------------------------------------------------------------------------
-- 0a. Live-schema preflight (5 Dec 2026 audit): phase6 expects the app
--     contract (events.created_by). The live database still carries
--     events.host_id only, so running phase6 before phase3 would fail
--     mid-way. Abort with an actionable message instead. Nothing here
--     changes anything.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.events') IS NULL THEN
    RAISE EXCEPTION 'phase6 preflight: public.events does not exist. Run the base schema setup first. Nothing was changed.';
  END IF;
  IF to_regclass('public.event_participants') IS NULL THEN
    RAISE EXCEPTION 'phase6 preflight: public.event_participants does not exist. Run the base schema setup first. Nothing was changed.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'created_by'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'host_id'
    ) THEN
      RAISE EXCEPTION 'phase6 preflight: events still uses host_id (no created_by column). Run migration/phase3-schema-alignment.sql first; phase6 expects the app contract. Nothing was changed.';
    END IF;
    RAISE EXCEPTION 'phase6 preflight: events has neither created_by nor host_id. Review the schema with the owner before running phase6. Nothing was changed.';
  END IF;
END $$;

DO $$
DECLARE
  v_dup_groups integer;
  v_extra_rows integer;
  v_sample     text;
BEGIN
  SELECT count(*), COALESCE(sum(rows - 1), 0)
    INTO v_dup_groups, v_extra_rows
  FROM (
    SELECT count(*) AS rows
    FROM public.event_participants
    GROUP BY event_id, user_id
    HAVING count(*) > 1
  ) d;

  IF v_dup_groups > 0 THEN
    SELECT string_agg(
             format('user %s on event %s: %s rows', user_id, event_id, dup_rows),
             '; ' ORDER BY dup_rows DESC
           )
      INTO v_sample
    FROM (
      SELECT event_id, user_id, count(*) AS dup_rows
      FROM public.event_participants
      GROUP BY event_id, user_id
      HAVING count(*) > 1
      ORDER BY dup_rows DESC
      LIMIT 5
    ) s;

    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = format(
        'PHASE6_PREFLIGHT_BLOCKED: event_participants holds %s duplicate (event_id,user_id) group(s) (%s extra row(s)). The UNIQUE constraint in the next step would abort mid-migration. De-duplicate first; this migration deliberately deletes and merges nothing. Samples: %s',
        v_dup_groups, v_extra_rows, COALESCE(v_sample, 'n/a')
      );
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Unique (event_id, user_id): a membership exists at most once, so
--    concurrent duplicate joins fail at the constraint instead of double-
--    counting. join_event treats that case as a no-op rejoin.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'event_participants_event_user_uniq'
      AND conrelid = 'public.event_participants'::regclass
  ) THEN
    ALTER TABLE public.event_participants
      ADD CONSTRAINT event_participants_event_user_uniq UNIQUE (event_id, user_id);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Guarded join RPC the events page calls first. SECURITY DEFINER with a
--    pinned search_path so the capacity check + insert are one atomic step
--    under the row lock; RLS is bypassed inside the function only, and it
--    refuses unauthenticated callers. join_event(uuid) => void.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.join_event(p_event_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max   integer;
  v_count integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  -- Idempotency BEFORE capacity: a repeated call for an already-joined user
  -- is a no-op success even when the event is full. Advisory at this point;
  -- the UNIQUE constraint is the final race guard for concurrent inserts.
  IF EXISTS (
    SELECT 1
    FROM public.event_participants
    WHERE event_id = p_event_id AND user_id = auth.uid()
  ) THEN
    RETURN;
  END IF;

  SELECT e.max_participants INTO v_max
  FROM public.events e
  WHERE e.id = p_event_id
  FOR UPDATE;  -- serialize concurrent joins on this event

  IF NOT FOUND THEN
    RAISE EXCEPTION 'EVENT_NOT_FOUND';
  END IF;

  SELECT count(*) INTO v_count
  FROM public.event_participants
  WHERE event_id = p_event_id;

  IF v_max IS NOT NULL AND v_count >= v_max THEN
    RAISE EXCEPTION 'EVENT_FULL';
  END IF;

  INSERT INTO public.event_participants (event_id, user_id)
  VALUES (p_event_id, auth.uid())
  ON CONFLICT (event_id, user_id) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.join_event(uuid) FROM anon;
REVOKE ALL ON FUNCTION public.join_event(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.join_event(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Backfill host membership (idempotent, insert-only, no deletion): the
--    creator was never persisted into event_participants before this round.
--    Every event whose host exists but is missing as a participant gets the
--    host row added.
-- ---------------------------------------------------------------------------
INSERT INTO public.event_participants (event_id, user_id)
SELECT e.id, e.created_by
FROM public.events e
WHERE e.created_by IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.event_participants ep
    WHERE ep.event_id = e.id AND ep.user_id = e.created_by
  );
