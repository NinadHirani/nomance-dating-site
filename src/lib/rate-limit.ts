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

export interface RateLimitWindow {
  count: number;
  resetAt: number;
}

export interface RateLimitStore {
  // Records one hit for key and returns the running count and window expiry.
  // Implementations must be atomic per key. May be async (a shared store
  // round-trips to its backend); the in-memory default stays synchronous.
  increment(key: string, windowMs: number, now: number): Promise<RateLimitWindow> | RateLimitWindow;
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

export async function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now()
): Promise<RateLimitResult> {
  const window = await store.increment(key, windowMs, now);
  return {
    ok: window.count <= limit,
    remaining: Math.max(0, limit - window.count),
    resetInMs: Math.max(0, window.resetAt - now),
  };
}

// Test hook: restore a fresh in-memory store after a test swapped in a
// shared-store implementation. Not for production use.
export function resetRateLimitStoreForTests(): void {
  store = new InMemoryRateLimitStore();
}

// Opportunistic cleanup so the in-memory map does not grow without bound.
// Meaningless for a shared store (it manages its own expiry).
export function sweepRateLimits(now: number = Date.now()): void {
  if (store === inMemoryStore) inMemoryStore.sweep(now);
}

// Client identity for IP-based limits.
//
// TRUST MODEL, verified against Vercel's own docs
// (vercel.com/docs/headers/request-headers, read Dec 2026):
//   "If you are trying to use Vercel behind a proxy, we currently overwrite
//    the X-Forwarded-For header and do not forward external IPs. This
//    restriction is in place to prevent IP spoofing."
// On Vercel (the deployment target of this app) the edge therefore strips any
// caller-supplied x-forwarded-for before our code runs, and
// x-vercel-forwarded-for is the platform's own copy ("identical to the
// x-forwarded-for header"). We prefer that Vercel-specific header, then
// x-real-ip, then x-forwarded-for; on Vercel all three are edge-set and a
// caller cannot prepend entries to rotate identities.
//
// OUTSIDE a trusted edge (local dev, self-hosting), NO proxy chain is trusted
// by default and the function FAILS CLOSED: every such caller shares the
// single "untrusted" bucket, so a spoofable header can never mint unlimited
// identities. A deployment that has verified its own trusted chain can opt in
// by setting NOMANCE_TRUSTED_PROXY_COUNT=n (the number of proxies between the
// client and this app that overwrite/append x-forwarded-for); the client IP
// is then the entry n hops from the right, which leading caller-supplied
// values cannot displace.
export function clientIdentifier(request: {
  headers: { get(name: string): string | null };
}): string {
  const vercel = firstEntry(request.headers.get("x-vercel-forwarded-for"));
  if (vercel) return vercel;
  const real = firstEntry(request.headers.get("x-real-ip"));
  if (real) return real;

  const chain = (request.headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const trusted = trustedProxyCount();
  if (trusted > 0 && chain.length > trusted) {
    return chain[chain.length - trusted];
  }
  return "untrusted";
}

function firstEntry(header: string | null): string | null {
  const first = header?.split(",")[0].trim();
  return first || null;
}

function trustedProxyCount(): number {
  const raw = Number(process.env.NOMANCE_TRUSTED_PROXY_COUNT);
  return Number.isInteger(raw) && raw > 0 ? raw : 0;
}
