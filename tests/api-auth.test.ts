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

describe("clientIdentifier (IP trust model)", () => {
  it("prefers the Vercel platform header (edge-set, caller cannot prepend)", () => {
    expect(
      clientIdentifier(fakeRequest({ headers: { "x-vercel-forwarded-for": "1.2.3.4, 5.6.7.8" } }))
    ).toBe("1.2.3.4");
  });

  it("ignores caller-supplied x-forwarded-for when the platform header is present", () => {
    expect(
      clientIdentifier(
        fakeRequest({
          headers: {
            "x-vercel-forwarded-for": "9.9.9.9",
            "x-forwarded-for": "6.6.6.6, 7.7.7.7",
          },
        })
      )
    ).toBe("9.9.9.9");
  });

  it("falls back to x-real-ip (also edge-set on Vercel)", () => {
    expect(clientIdentifier(fakeRequest({ headers: { "x-real-ip": "9.9.9.9" } }))).toBe("9.9.9.9");
  });

  it("fails closed without a trusted chain: every x-forwarded-for lands in the shared bucket", () => {
    // Regression for the rotation attack: leading caller-supplied values must
    // NOT mint unlimited identities when no trusted proxy chain is verified.
    for (const xff of ["1.1.1.1", "2.2.2.2", "1.1.1.1, 9.9.9.9", "3.3.3.3, 9.9.9.9"]) {
      expect(clientIdentifier(fakeRequest({ headers: { "x-forwarded-for": xff } }))).toBe("untrusted");
    }
  });

  it("with a configured trusted chain, leading caller values cannot change the identity", () => {
    const prev = process.env.NOMANCE_TRUSTED_PROXY_COUNT;
    process.env.NOMANCE_TRUSTED_PROXY_COUNT = "1";
    try {
      // The rightmost entry is the one the trusted proxy appended; rotating
      // the caller-supplied leading value changes nothing.
      expect(clientIdentifier(fakeRequest({ headers: { "x-forwarded-for": "1.1.1.1, 9.9.9.9" } }))).toBe("9.9.9.9");
      expect(clientIdentifier(fakeRequest({ headers: { "x-forwarded-for": "2.2.2.2, 9.9.9.9" } }))).toBe("9.9.9.9");
      expect(clientIdentifier(fakeRequest({ headers: { "x-forwarded-for": "3.3.3.3, 9.9.9.9" } }))).toBe("9.9.9.9");
      // Fewer entries than the trusted count cannot be attributed -> fail closed.
      expect(clientIdentifier(fakeRequest({ headers: { "x-forwarded-for": "5.5.5.5" } }))).toBe("untrusted");
    } finally {
      if (prev === undefined) delete process.env.NOMANCE_TRUSTED_PROXY_COUNT;
      else process.env.NOMANCE_TRUSTED_PROXY_COUNT = prev;
    }
  });

  it("rotation cannot evade the limit: spoofed headers share one bucket", async () => {
    sweepRateLimits();
    const r1 = await enforceRateLimit(
      fakeRequest({ headers: { "x-forwarded-for": "1.1.1.1" } }), "rot", 1, 60000
    );
    expect(r1).toBeNull();
    const r2 = await enforceRateLimit(
      fakeRequest({ headers: { "x-forwarded-for": "2.2.2.2" } }), "rot", 1, 60000
    );
    expect(r2).not.toBeNull();
    expect(r2!.status).toBe(429);
  });
});

describe("enforceRateLimit", () => {
  beforeEach(() => sweepRateLimits());

  it("passes through while under the limit", async () => {
    expect(await enforceRateLimit(fakeRequest(), "t", 3, 60000)).toBeNull();
    expect(await enforceRateLimit(fakeRequest(), "t", 3, 60000)).toBeNull();
  });

  it("returns a 429 with Retry-After once the limit is hit", async () => {
    for (let i = 0; i < 3; i++) await enforceRateLimit(fakeRequest(), "t2", 3, 60000);
    const blocked = await enforceRateLimit(fakeRequest(), "t2", 3, 60000);
    expect(blocked).not.toBeNull();
    expect(blocked!.status).toBe(429);
    expect(blocked!.headers.get("Retry-After")).toBeTruthy();
  });
});
