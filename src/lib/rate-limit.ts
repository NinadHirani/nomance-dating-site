// Phase 4: abuse prevention (D8) + security-review hardening.
//
// HONEST LIMITATION (keep this explicit whenever limits are described):
// this limiter is IN-MEMORY and PER-INSTANCE, best-effort only. On
// multi-instance or serverless deployments each instance counts separately,
// so the real global cap is (instances x limit), and a restart resets every
// window. Do NOT describe this as robust production abuse prevention. For a
// global cap, implement RateLimitStore below against a shared store (Upstash
// Redis, a Supabase table with an atomic upsert, etc.) and register it with
// setRateLimitStore(); the swap point already exists.

export interface RateLimitStore {
  // Records one hit for key and returns the running count and window expiry.
  // Implementations must be atomic per key.
  increment(key: string, windowMs: number, now: number): { count: number; resetAt: number };
}

// Default store: per-instance memory. See the limitation note above.
class InMemoryRateLimitStore implements RateLimitStore {
  private windows = new Map<string, { count: number; resetAt: number }>();

  increment(key: string, windowMs: number, now: number): { count: number; resetAt: number } {
    const existing = this.windows.get(key);
    if (!existing || existing.resetAt <= now) {
      const fresh = { count: 1, resetAt: now + windowMs };
      this.windows.set(key, fresh);
      return fresh;
    }
    existing.count += 1;
    return existing;
  }

  sweep(now: number): void {
    for (const [key, window] of this.windows) {
      if (window.resetAt <= now) this.windows.delete(key);
    }
  }
}

let store: RateLimitStore = new InMemoryRateLimitStore();
const inMemoryStore = store as InMemoryRateLimitStore;

// Swap in a shared-store implementation to make limits global across
// instances. Nothing else in the codebase needs to change.
export function setRateLimitStore(next: RateLimitStore): void {
  store = next;
}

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
  const window = store.increment(key, windowMs, now);
  return {
    ok: window.count <= limit,
    remaining: Math.max(0, limit - window.count),
    resetInMs: Math.max(0, window.resetAt - now),
  };
}

// Opportunistic cleanup so the in-memory map does not grow without bound.
// Meaningless for a shared store (it manages its own expiry).
export function sweepRateLimits(now: number = Date.now()): void {
  if (store === inMemoryStore) inMemoryStore.sweep(now);
}

// Client identity for IP-based limits.
//
// TRUSTED-PROXY ASSUMPTION: this app is served behind the platform edge
// (Vercel), which sets x-forwarded-for / x-real-ip to the real connecting
// address before the request reaches the route. The FIRST x-forwarded-for
// entry is therefore the edge-observed client IP, and a client-supplied value
// cannot displace it there. DO NOT rely on this where client headers pass
// through verbatim (a bare reverse proxy without header sanitization): a
// caller could rotate a spoofed x-forwarded-for per request and evade every
// IP-based limit. Verify the proxy's header behavior before trusting IP
// limits in any new deployment environment.
//
// Requests with no usable IP header share the single "unknown" bucket: that
// is deliberately fail-closed (they get limited collectively) rather than
// letting a header-less caller mint unlimited fresh identities.
export function clientIdentifier(request: {
  headers: { get(name: string): string | null };
}): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0].trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip") || "unknown";
}
