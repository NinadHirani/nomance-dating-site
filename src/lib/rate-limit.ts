// Phase 4: abuse prevention (D8).
// In-memory fixed-window rate limiter. Suits this deployment's single
// serverless region: each instance keeps its own window, which still bounds
// per-identity abuse but is not a global cap. Swap for a shared store
// (Upstash/Supabase) if the app scales to many instances.

type Window = { count: number; resetAt: number };

const buckets = new Map<string, Window>();

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  resetInMs: number;
}

export function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now()
): RateLimitResult {
  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, remaining: limit - 1, resetInMs: windowMs };
  }
  existing.count += 1;
  const remaining = Math.max(0, limit - existing.count);
  return { ok: existing.count <= limit, remaining, resetInMs: existing.resetAt - now };
}

// Opportunistic cleanup so the map does not grow without bound.
export function sweepRateLimits(now: number = Date.now()): void {
  for (const [key, window] of buckets) {
    if (window.resetAt <= now) buckets.delete(key);
  }
}

export function clientIdentifier(request: {
  headers: { get(name: string): string | null };
}): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return request.headers.get("x-real-ip") || "unknown";
}
