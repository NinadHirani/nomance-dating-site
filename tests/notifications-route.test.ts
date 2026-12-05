import { describe, it, expect, beforeEach, vi } from "vitest";
import type { NextRequest } from "next/server";

// Live-schema audit round 2 (5 Dec 2026): the live project has NO
// notifications table (Postgres reports 42P01, undefined_table). These
// tests pin the route's behaviour on that schema: GET degrades to an
// empty list, POST reports a clear 503, PATCH (mark_all and
// notification_ids) reports the same clear 503 instead of a raw 500.
// The Supabase admin client is mocked; @/lib/api-auth is mocked so the
// tests exercise the route handlers themselves.

const fakeState = vi.hoisted(() => ({
  admin: null as Record<string, unknown> | null,
  selectResult: { data: [] as Array<Record<string, unknown>>, error: null as { code?: string; message?: string } | null },
  unreadCount: 0,
  insertResult: { data: null as Record<string, unknown> | null, error: null as { code?: string; message?: string } | null },
  updateResult: { error: null as { code?: string; message?: string } | null },
  queries: [] as string[],
}));

vi.mock("@/lib/api-auth", () => ({
  resolveApiRouteMode: () => ({ kind: "authenticated" }),
  getSupabaseAdmin: () => fakeState.admin,
  isGuestRequest: () => false,
  requireUser: async () => ({ context: { supabaseAdmin: fakeState.admin, userId: "user-1" } }),
  enforceRateLimit: async () => null,
}));

type Thenable = {
  then: (
    onfulfilled?: (value: unknown) => unknown,
    onrejected?: (reason: unknown) => unknown
  ) => Promise<unknown>;
};

function makeAdmin() {
  const from = () => {
    const chain: Record<string, unknown> & Thenable = {
      select: (...args: unknown[]) => {
        fakeState.queries.push("select");
        if ((args[1] as { count?: string } | undefined)?.count) fakeState.queries.push("count");
        return chain;
      },
      eq: () => { fakeState.queries.push("eq"); return chain; },
      order: () => { fakeState.queries.push("order"); return chain; },
      limit: () => { fakeState.queries.push("limit"); return chain; },
      is: () => { fakeState.queries.push("is"); return chain; },
      insert: () => { fakeState.queries.push("insert"); return chain; },
      update: () => { fakeState.queries.push("update"); return chain; },
      in: () => { fakeState.queries.push("in"); return chain; },
      single: () => { fakeState.queries.push("single"); return chain; },
      then: (
        resolve?: (value: unknown) => unknown,
        reject?: (reason: unknown) => unknown
      ) => {
        let result: unknown;
        if (fakeState.queries.includes("insert")) {
          result = fakeState.insertResult;
        } else if (fakeState.queries.includes("update")) {
          result = fakeState.updateResult;
        } else if (fakeState.queries.includes("count")) {
          result = { count: fakeState.unreadCount, error: null };
        } else {
          result = fakeState.selectResult;
        }
        fakeState.queries = [];
        return Promise.resolve(result).then(resolve, reject);
      },
    };
    return chain;
  };
  return { from };
}

import { GET, POST, PATCH } from "@/app/api/notifications/route";

function req(url: string, init?: RequestInit) {
  return new Request(url, init) as unknown as NextRequest;
}

const MISSING = { code: "42P01", message: 'relation "public.notifications" does not exist' };

describe("notifications route on the audited live schema (no notifications table)", () => {
  beforeEach(() => {
    fakeState.admin = makeAdmin();
    fakeState.selectResult = { data: [], error: null };
    fakeState.unreadCount = 0;
    fakeState.insertResult = { data: null, error: null };
    fakeState.updateResult = { error: null };
    fakeState.queries = [];
  });

  it("GET returns an empty list, not a 500, when the table is missing (42P01)", async () => {
    fakeState.selectResult = { data: [], error: MISSING };
    const res = await GET(req("http://localhost/api/notifications"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ notifications: [], unread_count: 0 });
  });

  it("GET still returns rows and unread count when the table exists", async () => {
    fakeState.selectResult = { data: [{ id: "n1" }], error: null };
    fakeState.unreadCount = 3;
    const res = await GET(req("http://localhost/api/notifications"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.notifications).toHaveLength(1);
    expect(body.unread_count).toBe(3);
  });

  it("POST reports a clear 503 when the table is missing (42P01)", async () => {
    fakeState.insertResult = { data: null, error: MISSING };
    const res = await POST(req("http://localhost/api/notifications", {
      method: "POST",
      body: JSON.stringify({ user_id: "user-1", type: "new_like", title: "hi" }),
    }));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toMatch(/not provisioned/i);
  });

  it("PATCH mark_all reports a clear 503 when the table is missing (42P01)", async () => {
    fakeState.updateResult = { error: MISSING };
    const res = await PATCH(req("http://localhost/api/notifications", {
      method: "PATCH",
      body: JSON.stringify({ mark_all: true }),
    }));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toMatch(/not provisioned/i);
  });

  it("PATCH notification_ids reports a clear 503 when the table is missing (42P01)", async () => {
    fakeState.updateResult = { error: MISSING };
    const res = await PATCH(req("http://localhost/api/notifications", {
      method: "PATCH",
      body: JSON.stringify({ notification_ids: ["n1", "n2"] }),
    }));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toMatch(/not provisioned/i);
  });

  it("PATCH mark_all still succeeds when the table exists", async () => {
    const res = await PATCH(req("http://localhost/api/notifications", {
      method: "PATCH",
      body: JSON.stringify({ mark_all: true }),
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
  });

  it("POST still surfaces unrelated database errors as a 500", async () => {
    fakeState.insertResult = { data: null, error: { code: "23503", message: "foreign key violation" } };
    const res = await POST(req("http://localhost/api/notifications", {
      method: "POST",
      body: JSON.stringify({ user_id: "user-1", type: "new_like", title: "hi" }),
    }));
    expect(res.status).toBe(500);
  });
});
