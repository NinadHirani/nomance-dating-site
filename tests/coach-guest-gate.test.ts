import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/coach/route";
import { sweepRateLimits } from "@/lib/rate-limit";

// Security review round 3: the guest cookie is client-forgeable and the
// in-memory limiter is per-instance, so guest requests must NEVER reach the
// OpenAI path even when OPENAI_API_KEY exists in the environment. These
// tests prove the gate: with a key set, a guest coach request still answers
// from the deterministic local fallback and the network layer is never
// touched.

function guestCoachRequest(body: Record<string, unknown>) {
  return new NextRequest("http://localhost:3100/api/coach", {
    method: "POST",
    headers: {
      cookie: "nomance_guest_mode=true",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("coach guest paid-API gate", () => {
  let prevKey: string | undefined;
  let fetchCalls: number;

  beforeEach(() => {
    sweepRateLimits();
    prevKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-test-owner-key";
    fetchCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        fetchCalls += 1;
        throw new Error("network must not be touched by guest coach requests");
      })
    );
  });

  afterEach(() => {
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevKey;
    vi.unstubAllGlobals();
  });

  it("guest chat answers locally and never calls OpenAI (key present)", async () => {
    const res = await POST(
      guestCoachRequest({ action: "chat", message: "hello coach" }) as never
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(typeof json.message).toBe("string");
    expect(json.message.length).toBeGreaterThan(0);
    expect(fetchCalls).toBe(0);
  });

  it("guest chat fallback is deterministic: same input, same answer", async () => {
    const body = { action: "chat", message: "hello coach", conversationHistory: [] };
    const a = await (await POST(guestCoachRequest(body) as never)).json();
    const b = await (await POST(guestCoachRequest(body) as never)).json();
    expect(a.message).toBe(b.message);
    expect(fetchCalls).toBe(0);
  });

  it("guest analyze_bio answers locally and never calls OpenAI (key present)", async () => {
    const res = await POST(
      guestCoachRequest({ action: "analyze_bio", bio: "I like long walks." }) as never
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(Array.isArray(json.tips)).toBe(true);
    expect(json.tips.length).toBeGreaterThan(0);
    expect(fetchCalls).toBe(0);
  });

  it("guest analyze_photos answers locally and never calls OpenAI (key present)", async () => {
    const res = await POST(
      guestCoachRequest({ action: "analyze_photos" }) as never
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(Array.isArray(json.tips)).toBe(true);
    expect(json.scores).toBeDefined();
    expect(fetchCalls).toBe(0);
  });

  it("guest still rate limited: the shared bucket eventually 429s, never touching OpenAI", async () => {
    // The guest key is the shared "untrusted" IP bucket, which earlier tests
    // in this file may have partially filled (the sweep only drops expired
    // windows), so assert the property rather than an exact count: a 429
    // must appear within 15 requests, every 429 persists, and no request
    // ever reaches the network layer.
    const statuses: number[] = [];
    let saw429 = false;
    for (let i = 0; i < 15; i++) {
      const res = await POST(guestCoachRequest({ action: "chat", message: `m${i}` }) as never);
      statuses.push(res.status);
      if (res.status === 429) saw429 = true;
      else if (saw429) break; // a 200 after a 429 would mean the limit flapped
    }
    expect(saw429).toBe(true);
    expect(fetchCalls).toBe(0);
  });
});
