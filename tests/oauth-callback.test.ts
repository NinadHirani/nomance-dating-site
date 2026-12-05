import { describe, it, expect, beforeEach, vi } from "vitest";

// Phase 6: OAuth callback username uniqueness/retry and visible profile
// creation failures. The Supabase server client is mocked; the fake records
// inserts and can be told which username is taken.

const fakeState = vi.hoisted(() => ({
  existingProfile: null as { id: string } | null,
  takenUsernames: new Set<string>(),
  inserts: [] as Array<Record<string, unknown>>,
  insertError: null as { code?: string; message?: string } | null | unknown[],
  exchangeResult: { data: { user: null as null | Record<string, unknown> }, error: null as null | Error },
}));

vi.mock("@/lib/supabase-server", () => ({
  createSupabaseServer: async () => {
    const maybeSingle = () => Promise.resolve({ data: fakeState.existingProfile ?? (fakeState.takenUsernames.has(currentUsernameEq()) ? { id: "other" } : null), error: null });
    let lastEqColumn = "";
    let lastEqValue = "";
    function currentUsernameEq() { return lastEqColumn === "username" ? lastEqValue : ""; }
    const builder = {
      select: () => builder,
      eq: (col: string, val: string) => { lastEqColumn = col; lastEqValue = val; return builder; },
      maybeSingle,
      insert: (payload: Record<string, unknown>) => ({
        then: undefined as never,
        ...{},
      }),
    };
    // insert() must be awaitable and return { error }
    const from = (_table: string) => {
      const chain = {
        select: () => chain,
        eq: (col: string, val: string) => { lastEqColumn = col; lastEqValue = val; return chain; },
        maybeSingle,
        insert: async (payload: Record<string, unknown>) => {
          fakeState.inserts.push(payload);
          // insertError may be a queue (first element consumed per insert),
          // letting a test simulate a live 23505 then success.
          if (Array.isArray(fakeState.insertError)) {
            return { data: null, error: (fakeState.insertError as unknown[]).shift() ?? null };
          }
          return { data: null, error: fakeState.insertError };
        },
      };
      return chain;
    };
    return {
      auth: { exchangeCodeForSession: async () => fakeState.exchangeResult },
      from,
    };
  },
}));

import { GET } from "@/app/auth/callback/route";
import { resolveNextUrl } from "@/lib/next-redirect";

function requestFor(url: string) {
  return new Request(url);
}

const USER = {
  id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  email: "new.user@example.com",
  user_metadata: { user_name: "new.user", full_name: "New User" },
};

beforeEach(() => {
  fakeState.existingProfile = null;
  fakeState.takenUsernames = new Set();
  fakeState.inserts = [];
  fakeState.insertError = null;
  fakeState.exchangeResult = { data: { user: USER }, error: null };
});

describe("OAuth callback profile setup", () => {
  it("creates the profile with the sanitized preferred username and redirects to next", async () => {
    const res = await GET(requestFor("http://localhost:3100/auth/callback?code=c&next=/matches"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/matches");
    expect(fakeState.inserts).toHaveLength(1);
    expect(fakeState.inserts[0]).toMatchObject({ id: USER.id, username: "new.user" });
  });

  it("retries with a deterministic fallback when the first username is taken", async () => {
    fakeState.takenUsernames.add("new.user");
    fakeState.insertError = null;
    const res = await GET(requestFor("http://localhost:3100/auth/callback?code=c"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/social");
    expect(fakeState.inserts).toHaveLength(1);
    expect(String(fakeState.inserts[0]?.username)).toBe(`new.user-${USER.id.replace(/-/g, "").slice(0, 6)}`);
  });

  it("retries on a live 23505 unique violation and eventually lands a username", async () => {
    // No username pre-taken; instead the FIRST insert races and hits the DB's
    // UNIQUE constraint, the second insert (fallback candidate) succeeds.
    fakeState.insertError = [
      { code: "23505", message: "duplicate key value violates unique constraint" },
      null,
    ];
    const res = await GET(requestFor("http://localhost:3100/auth/callback?code=c"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/social");
    expect(fakeState.inserts).toHaveLength(2);
    expect(fakeState.inserts[0]).toMatchObject({ username: "new.user" });
    expect(String(fakeState.inserts[1]?.username)).toBe(
      `new.user-${USER.id.replace(/-/g, "").slice(0, 6)}`
    );
  });

  it("redirects to /onboarding with a visible profile_error when creation fails", async () => {
    fakeState.insertError = { code: "42501", message: "row-level security violation" };
    const res = await GET(requestFor("http://localhost:3100/auth/callback?code=c"));
    expect(res.status).toBe(307);
    const loc = res.headers.get("location") ?? "";
    expect(loc).toContain("/onboarding");
    expect(loc).toContain("profile_error=");
    // session user is NOT logged out: no /auth redirect
    expect(loc).not.toContain("/auth");
  });

  it("no code: redirect to /auth with the auth error", async () => {
    const res = await GET(requestFor("http://localhost:3100/auth/callback"));
    expect(res.status).toBe(307);
    const loc = res.headers.get("location") ?? "";
    expect(loc).toContain("/auth?error=");
  });
});

describe("open-redirect guard: resolveNextUrl (Phase 6 review round)", () => {
  const ORIGIN = "http://localhost:3100";

  it("passes same-origin relative paths through (path, query, hash)", () => {
    expect(resolveNextUrl("/matches", ORIGIN)).toBe("/matches");
    expect(resolveNextUrl("/events?tab=upcoming#top", ORIGIN)).toBe("/events?tab=upcoming#top");
    expect(resolveNextUrl("/", ORIGIN)).toBe("/");
  });

  it("falls back to /social for missing or non-relative values", () => {
    expect(resolveNextUrl(null, ORIGIN)).toBe("/social");
    expect(resolveNextUrl("", ORIGIN)).toBe("/social");
    expect(resolveNextUrl("   ", ORIGIN)).toBe("/social");
    expect(resolveNextUrl("matches", ORIGIN)).toBe("/social");
  });

  it("rejects protocol-relative and absolute foreign URLs", () => {
    expect(resolveNextUrl("//evil.com", ORIGIN)).toBe("/social");
    expect(resolveNextUrl("//evil.com/path", ORIGIN)).toBe("/social");
    expect(resolveNextUrl("https://evil.com/social", ORIGIN)).toBe("/social");
    expect(resolveNextUrl("http://localhost:3100.evil.com/x", ORIGIN)).toBe("/social");
  });

  it("rejects scheme and encoded-bypass payloads", () => {
    expect(resolveNextUrl("javascript:alert(1)", ORIGIN)).toBe("/social");
    expect(resolveNextUrl("data:text/html,<script>alert(1)</script>", ORIGIN)).toBe("/social");
    expect(resolveNextUrl("/\\evil.com", ORIGIN)).toBe("/social");
    expect(resolveNextUrl("/social\u0000?x=1", ORIGIN)).toBe("/social");
  });

  it("keeps the redirect inside the request origin end-to-end", async () => {
    const res = await GET(requestFor("http://localhost:3100/auth/callback?code=c&next=//evil.com"));
    expect(res.status).toBe(307);
    const loc = res.headers.get("location") ?? "";
    expect(loc.startsWith("http://localhost:3100")).toBe(true);
    expect(loc).toContain("/social");
    expect(loc).not.toContain("evil.com");
  });
});
