import { describe, it, expect, beforeEach } from "vitest";
import {
  isGuestRequest,
  resolveApiRouteMode,
  bindProfileUserId,
  enforceRateLimit,
} from "@/lib/api-auth";
import { clientIdentifier, sweepRateLimits } from "@/lib/rate-limit";

// Minimal NextRequest stand-ins: the helpers only touch cookies and headers.
function fakeRequest(opts: { cookie?: string; headers?: Record<string, string> } = {}) {
  return {
    cookies: {
      get: (name: string) =>
        opts.cookie !== undefined && name === "nomance_guest_mode"
          ? { value: opts.cookie }
          : undefined,
    },
    headers: { get: (name: string) => opts.headers?.[name] ?? null },
  } as never;
}

describe("isGuestRequest", () => {
  it("is true only for the explicit guest cookie value 'true'", () => {
    expect(isGuestRequest(fakeRequest({ cookie: "true" }))).toBe(true);
    expect(isGuestRequest(fakeRequest({ cookie: "false" }))).toBe(false);
    expect(isGuestRequest(fakeRequest())).toBe(false);
  });
});

describe("resolveApiRouteMode (auth/guest routing)", () => {
  it("guest cookie wins even when Supabase is configured", () => {
    expect(resolveApiRouteMode(fakeRequest({ cookie: "true" }), true).kind).toBe("guest");
    expect(resolveApiRouteMode(fakeRequest({ cookie: "true" }), false).kind).toBe("guest");
  });

  it("non-guest with no admin config is unavailable, never demo", () => {
    // Regression: !getSupabaseAdmin() alone must not open the demo path.
    expect(resolveApiRouteMode(fakeRequest(), false).kind).toBe("unavailable");
  });

  it("non-guest with admin config requires authentication", () => {
    expect(resolveApiRouteMode(fakeRequest(), true).kind).toBe("authenticated");
  });
});

describe("bindProfileUserId (identity binding)", () => {
  it("always keys the context lookup to the session user", () => {
    expect(bindProfileUserId("session-user", "attacker-supplied-id")).toBe("session-user");
  });

  it("returns null for guest calls even if a client supplies an id", () => {
    expect(bindProfileUserId(null, "attacker-supplied-id")).toBeNull();
    expect(bindProfileUserId(null)).toBeNull();
  });
});

describe("clientIdentifier", () => {
  it("uses the first x-forwarded-for entry (edge-observed client IP)", () => {
    expect(
      clientIdentifier(fakeRequest({ headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" } }))
    ).toBe("1.2.3.4");
  });

  it("falls back to x-real-ip, then the shared 'unknown' bucket", () => {
    expect(clientIdentifier(fakeRequest({ headers: { "x-real-ip": "9.9.9.9" } }))).toBe("9.9.9.9");
    expect(clientIdentifier(fakeRequest())).toBe("unknown");
  });
});

describe("enforceRateLimit", () => {
  beforeEach(() => sweepRateLimits());

  it("passes through while under the limit", () => {
    expect(enforceRateLimit(fakeRequest(), "t", 3, 60000)).toBeNull();
    expect(enforceRateLimit(fakeRequest(), "t", 3, 60000)).toBeNull();
  });

  it("returns a 429 with Retry-After once the limit is hit", () => {
    for (let i = 0; i < 3; i++) enforceRateLimit(fakeRequest(), "t2", 3, 60000);
    const blocked = enforceRateLimit(fakeRequest(), "t2", 3, 60000);
    expect(blocked).not.toBeNull();
    expect(blocked!.status).toBe(429);
    expect(blocked!.headers.get("Retry-After")).toBeTruthy();
  });
});
