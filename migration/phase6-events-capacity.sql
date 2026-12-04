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
-- 1. Unique (event_id, user_id): a membership exists at most once, so
--    concurrent duplicate joins fail at the constraint instead of double-
--    counting. join_event treats that case as a no-op rejoin.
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

-- 2. Guarded join RPC the events page calls first. SECURITY DEFINER with a
--    pinned search_path so the capacity check + insert are one atomic step
--    under the row lock; RLS is bypassed inside the function only, and it
--    refuses unauthenticated callers. join_event(uuid) => void.
CREATE OR REPLACE FUNCTION public.join_event(p_event_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max integer;
  v_count integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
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

-- 3. Backfill host membership (idempotent, insert-only, no deletion): the
--    creator was never persisted into event_participants before this round.
--    Every event whose host exists but is missing as a participant gets the
--    host row added.
INSERT INTO public.event_participants (event_id, user_id)
SELECT e.id, e.created_by
FROM public.events e
WHERE e.created_by IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.event_participants ep
    WHERE ep.event_id = e.id AND ep.user_id = e.created_by
  );
