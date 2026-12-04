import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Phase 6 / D9: the middleware must never render a protected page on an
// unverified session. Guest mode and placeholder Supabase config stay
// intentional pass-throughs.
const { getUserMock } = vi.hoisted(() => ({ getUserMock: vi.fn() }));

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

import { middleware, AUTH_TIMEOUT_MS } from "../middleware";
import { NextRequest } from "next/server";

function req(path: string, cookieHeader?: string) {
  return new NextRequest(`http://localhost:3100${path}`, {
    headers: cookieHeader ? { cookie: cookieHeader } : {},
  });
}

const ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://real-project.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "real-anon-key",
};

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) process.env[k] = v;
  getUserMock.mockReset();
});

afterEach(() => {
  for (const k of Object.keys(ENV)) delete process.env[k];
  vi.useRealTimers();
});

describe("middleware session outcomes", () => {
  it("guest cookie passes through without touching Supabase", async () => {
    const res = await middleware(req("/social", "nomance_guest_mode=true"));
    expect(res.status).toBe(200);
    expect(getUserMock).not.toHaveBeenCalled();
  });

  it("placeholder Supabase config passes through (demo platform state)", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "YOUR_ANON_KEY";
    const res = await middleware(req("/social"));
    expect(res.status).toBe(200);
    expect(getUserMock).not.toHaveBeenCalled();
  });

  it("no sb-* cookie: protected pages redirect to /auth", async () => {
    const res = await middleware(req("/social"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/auth");
    expect(getUserMock).not.toHaveBeenCalled();
  });

  it("verified session: page renders; authed user is bounced off /auth to /social", async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    const ok = await middleware(req("/social", "sb-project-auth-token=abc"));
    expect(ok.status).toBe(200);
    const bounced = await middleware(req("/auth", "sb-project-auth-token=abc"));
    expect(bounced.headers.get("location")).toContain("/social");
  });

  it("REGRESSION D9: expired/malformed session cookie FAILS CLOSED to /auth", async () => {
    getUserMock.mockResolvedValue({
      data: { user: null },
      error: { message: "Invalid JWT", status: 401 },
    });
    const res = await middleware(req("/social", "sb-project-auth-token=garbage"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/auth");
    expect(res.headers.get("location")).toContain("error=");
  });

  it("REGRESSION D9: thrown verification error FAILS CLOSED (was: allowed render)", async () => {
    getUserMock.mockRejectedValue(new Error("network unreachable"));
    const res = await middleware(req("/social", "sb-project-auth-token=abc"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/auth");
  });

  it("REGRESSION D9: verification timeout FAILS CLOSED (was: allowed render)", async () => {
    vi.useFakeTimers();
    getUserMock.mockReturnValue(new Promise(() => {}));
    const pending = middleware(req("/social", "sb-project-auth-token=abc"));
    const assertion = (async () => {
      await vi.advanceTimersByTimeAsync(AUTH_TIMEOUT_MS + 1);
      const res = await pending;
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/auth");
      expect(res.headers.get("location")).toContain("verified+in+time");
    })();
    await assertion;
  });

  it("unknown outcome on /auth itself still renders the sign-in page", async () => {
    getUserMock.mockRejectedValue(new Error("down"));
    const res = await middleware(req("/auth", "sb-project-auth-token=abc"));
    expect(res.status).toBe(200);
  });
});
