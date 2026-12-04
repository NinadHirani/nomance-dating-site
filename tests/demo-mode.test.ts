import { describe, it, expect, vi } from "vitest";

const state = vi.hoisted(() => ({ configured: false }));
vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => state.configured,
}));

import { isDemoContext } from "@/lib/demo-mode";

describe("isDemoContext", () => {
  it("is true when Supabase is unconfigured", () => {
    state.configured = false;
    expect(isDemoContext(undefined)).toBe(true);
    expect(isDemoContext({ id: "a1b2c3d4-e5f6-4789-8abc-def012345678" })).toBe(true);
  });

  it("is true for a guest user regardless of backend state or id shape", () => {
    state.configured = true;
    expect(isDemoContext({ id: "00000000-0000-0000-0000-000000000001", is_guest: true })).toBe(true);
  });

  it("is false for an authenticated user whose UUID starts with hex d (no prefix guessing)", () => {
    state.configured = true;
    expect(isDemoContext({ id: "d4f0a1b2-3c4d-5e6f-7a8b-9c0d1e2f3a4b" })).toBe(false);
  });

  it("is false for an authenticated user with a normal UUID", () => {
    state.configured = true;
    expect(isDemoContext({ id: "a1b2c3d4-e5f6-4789-8abc-def012345678" })).toBe(false);
  });
});
