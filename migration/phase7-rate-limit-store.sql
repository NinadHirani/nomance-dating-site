-- Phase 7: shared rate-limit store (owner-run; additive only, no existing data touched).
--
-- WHAT THIS ENABLES: RATE_LIMIT_STORE=supabase in the app environment swaps
-- the per-instance in-memory rate limiter for this table, making the API
-- route limits GLOBAL across serverless instances (the in-memory store's
-- documented limitation). Until this migration runs, leaving the env var
-- unset keeps the current per-instance behaviour; the app fails open to it
-- automatically if the RPC is missing.
--
-- SAFETY: additive only. One new table + one SECURITY DEFINER function.
-- RLS is enabled on the table with NO policies (service-role bypasses RLS;
-- anon/authenticated get nothing), grants to anon/authenticated are revoked,
-- and the function refuses any caller that is not service_role.
--
-- Rerunnable: guarded with IF NOT EXISTS / CREATE OR REPLACE.

create table if not exists public.rate_limit_counters (
  key text primary key,
  count integer not null default 0,
  reset_at timestamptz not null
);

-- Lock the table down: service_role bypasses RLS; everyone else gets nothing.
alter table public.rate_limit_counters enable row level security;
revoke all on table public.rate_limit_counters from anon, authenticated;

create or replace function public.rate_limit_increment(
  p_key text,
  p_window_ms bigint,
  p_now timestamptz default now()
)
returns table (count bigint, reset_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_reset_at timestamptz;
  v_window interval;
begin
  -- Only the service-role key may call this (the app's server routes).
  if coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'RATE_LIMIT_INCREMENT_FORBIDDEN: caller is not service_role'
      using errcode = 'P0001';
  end if;

  v_window := make_interval(secs => (p_window_ms::double precision / 1000.0));

  -- Atomic fixed-window counter. A stale window resets to 1 in the same
  -- statement, so concurrent callers on the boundary cannot both win.
  insert into public.rate_limit_counters (key, count, reset_at)
  values (p_key, 1, p_now + v_window)
  on conflict (key) do update
    set count = case
          when public.rate_limit_counters.reset_at <= p_now then 1
          else public.rate_limit_counters.count + 1
        end,
        reset_at = case
          when public.rate_limit_counters.reset_at <= p_now then p_now + v_window
          else public.rate_limit_counters.reset_at
        end
  returning count, reset_at into v_count, v_reset_at;

  return query select v_count::bigint, v_reset_at;
end;
$$;

revoke all on function public.rate_limit_increment(text, bigint, timestamptz) from anon, authenticated;

-- Optional hygiene (run manually later if wanted, NOT part of normal traffic):
-- expired windows are simply overwritten by the upsert, so no cleanup job is
-- required for correctness; rows only linger when keys stop being hit.
