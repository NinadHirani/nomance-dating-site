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
import { validatedRateWindow } from "./shared-window";

export function createSupabaseRateLimitStore(client: SupabaseClient): RateLimitStore {
  return {
    async increment(key, windowMs, now) {
      const { data, error } = await client.rpc("rate_limit_increment", {
        p_key: key,
        p_window_ms: windowMs,
        p_now: new Date(now).toISOString(),
      });
      if (error || data == null) throw new Error("Shared rate limiter unavailable");
      return validatedRateWindow(data, now);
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
    console.warn("[rate-limit] Shared store requested but credentials are missing; protected requests will fail closed.");
    setRateLimitStore({ increment() { throw new Error("Shared rate limiter unavailable"); } });
    return;
  }
  setRateLimitStore(createSupabaseRateLimitStore(buildClient()));
}
