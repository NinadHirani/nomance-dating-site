-- ============================================================
-- NOMANCE: READ-ONLY duplicate-match review report
-- Companion to migration/phase1-security-hardening.sql Preflight 1.
-- Run this FIRST if the hardening script aborts on duplicates.
-- It changes nothing. Decide remediation with the repo owner BEFORE
-- deleting or merging anything: matches rows are referenced by
-- messages (ON DELETE CASCADE), so "deduplicating" a pair can silently
-- delete a conversation history. There is no automatic remediation in
-- this repository on purpose.
-- ============================================================

-- 1. Every unordered pair stored more than once, with row details.
SELECT
  least(user_1, user_2) AS pair_a,
  greatest(user_1, user_2) AS pair_b,
  count(*) AS rows_in_pair,
  array_agg(id ORDER BY created_at) AS match_ids,
  array_agg(status ORDER BY created_at) AS statuses,
  array_agg(created_at ORDER BY created_at) AS created_ats
FROM public.matches
GROUP BY 1, 2
HAVING count(*) > 1
ORDER BY rows_in_pair DESC, pair_a;

-- 2. Self-matches (user_1 = user_2), if any.
SELECT id, user_1, user_2, status, created_at
FROM public.matches
WHERE user_1 = user_2;

-- 3. Conversations hanging off duplicated pairs (these are what a
-- careless merge would destroy).
SELECT m.id AS match_id,
       least(m.user_1, m.user_2) AS pair_a,
       greatest(m.user_1, m.user_2) AS pair_b,
       count(msg.id) AS message_count
FROM public.matches m
JOIN public.messages msg ON msg.match_id = m.id
WHERE (least(m.user_1, m.user_2), greatest(m.user_1, m.user_2)) IN (
  SELECT least(user_1, user_2), greatest(user_1, user_2)
  FROM public.matches GROUP BY 1, 2 HAVING count(*) > 1
)
GROUP BY m.id, pair_a, pair_b
ORDER BY message_count DESC;
