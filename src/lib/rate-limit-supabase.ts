// Phase 7 (coverage round): optional SHARED rate-limit store backed by the
// app's own Supabase project, so the per-route limits become global across
// serverless instances instead of per-instance best-effort.
//
// No new secrets: it reuses NEXT_PUBLIC_SUPABASE_URL +
// SUPABASE_SERVICE_ROLE_KEY that the API routes already require. It never
// weakens security: the backing table is service-role only (RLS on, no anon or
// authenticated grants) and the RPC refuses non-service-role callers.
//
// OWNER GATE (see migration/phase7-rate-limit-store.sql):
//   1. Run that migration in the Supabase project.
//   2. Set RATE_LIMIT_STORE=supabase in the deployment environment.
// Until both hold, the limiter stays on the documented per-instance
// in-memory store. The migration is additive only: it creates one table and
// one function and touches no existing data.
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { RateLimitStore, setRateLimitStore } from "./rate-limit";

interface RateLimitRpcRow {
  count: number;
  reset_at: string | number;
}

export function createSupabaseRateLimitStore(client: SupabaseClient): RateLimitStore {
  return {
    async increment(key, windowMs, now) {
      try {
        const { data, error } = await client.rpc("rate_limit_increment", {
          p_key: key,
          p_window_ms: windowMs,
          p_now: new Date(now).toISOString(),
        });
        if (error || data == null) {
          // FAIL-OPEN by design, documented: availability beats strictness and
          // this matches the in-memory limiter's best-effort contract. A
          // missing function (PGRST202) means the owner has not run the
          // phase 7 migration yet; a dead database is treated the same way
          // rather than taking every request down.
          console.error(
            "[rate-limit] shared store unavailable, failing open:",
            error?.message ?? "empty result"
          );
          return { count: 1, resetAt: now + windowMs };
        }
        const row = (Array.isArray(data) ? data[0] : data) as RateLimitRpcRow;
        const resetAt =
          typeof row.reset_at === "number" ? row.reset_at : new Date(row.reset_at).getTime();
        return { count: Number(row.count), resetAt };
      } catch (err) {
        console.error("[rate-limit] shared store threw, failing open:", err);
        return { count: 1, resetAt: now + windowMs };
      }
    },
  };
}

let initialized = false;

/** Test hook: re-arm the init guard and restore the in-memory store. */
export function resetSharedRateLimitStoreForTests(): void {
  initialized = false;
}

/**
 * Opt-in wiring. Called once when the API auth module loads; a no-op unless
 * RATE_LIMIT_STORE=supabase AND the service-role credentials exist.
 * `buildClient` is injectable so tests can stub the Supabase client.
 */
export function initSharedRateLimitStore(
  buildClient: () => SupabaseClient = () =>
    createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
      process.env.SUPABASE_SERVICE_ROLE_KEY ?? ""
    )
): void {
  if (initialized) return;
  initialized = true;
  if (process.env.RATE_LIMIT_STORE !== "supabase") return;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || key.includes("YOUR_")) {
    console.warn(
      "[rate-limit] RATE_LIMIT_STORE=supabase is set but service-role credentials are missing; staying on the per-instance in-memory limiter"
    );
    return;
  }
  setRateLimitStore(createSupabaseRateLimitStore(buildClient()));
}
