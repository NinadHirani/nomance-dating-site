import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  createSupabaseRateLimitStore,
  initSharedRateLimitStore,
  resetSharedRateLimitStoreForTests,
} from "../src/lib/rate-limit-supabase";
import { rateLimit, resetRateLimitStoreForTests } from "../src/lib/rate-limit";
import type { SupabaseClient } from "@supabase/supabase-js";

type RpcResult = { data: unknown; error: { message: string } | null };

const stubClient = (result: RpcResult | Error) =>
  ({
    rpc: vi.fn(async () => {
      if (result instanceof Error) throw result;
      return result;
    }),
  }) as unknown as SupabaseClient & { rpc: ReturnType<typeof vi.fn> };

const NOW = 1_700_000_000_000;

describe("createSupabaseRateLimitStore", () => {
  it("maps a single-row rpc result to count/resetAt", async () => {
    const client = stubClient({ data: { count: 3, reset_at: "2026-12-04T10:00:05Z" }, error: null });
    const win = await createSupabaseRateLimitStore(client).increment("k", 60000, NOW);
    expect(win.count).toBe(3);
    expect(win.resetAt).toBe(new Date("2026-12-04T10:00:05Z").getTime());
    expect((client as { rpc: ReturnType<typeof vi.fn> }).rpc).toHaveBeenCalledWith(
      "rate_limit_increment",
      { p_key: "k", p_window_ms: 60000, p_now: new Date(NOW).toISOString() }
    );
  });

  it("maps a SETOF (array) rpc result the same way", async () => {
    const client = stubClient({ data: [{ count: 7, reset_at: 1700000005000 }], error: null });
    const win = await createSupabaseRateLimitStore(client).increment("k", 60000, NOW);
    expect(win.count).toBe(7);
    expect(win.resetAt).toBe(1700000005000);
  });

  it("fails open on an rpc error with a fresh window (documented availability-first choice)", async () => {
    const client = stubClient({ data: null, error: { message: "PGRST202 function not found" } });
    const win = await createSupabaseRateLimitStore(client).increment("k", 60000, NOW);
    expect(win.count).toBe(1);
    expect(win.resetAt).toBe(NOW + 60000);
  });

  it("fails open when the database client throws", async () => {
    const client = stubClient(new Error("connection refused"));
    const win = await createSupabaseRateLimitStore(client).increment("k", 60000, NOW);
    expect(win.count).toBe(1);
    expect(win.resetAt).toBe(NOW + 60000);
  });
});

describe("initSharedRateLimitStore (opt-in wiring)", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    resetRateLimitStoreForTests();
    resetSharedRateLimitStoreForTests();
  });

  it("is a no-op unless RATE_LIMIT_STORE=supabase", async () => {
    vi.stubEnv("RATE_LIMIT_STORE", "memory");
    let built = 0;
    initSharedRateLimitStore(() => {
      built += 1;
      return stubClient({ data: null, error: null }) as unknown as SupabaseClient;
    });
    expect(built).toBe(0);
    // the in-memory store still answers synchronously
    expect((await rateLimit("plain-key", 5, 60000, 1000)).ok).toBe(true);
  });

  it("does not swap the store when service-role credentials are missing", async () => {
    vi.stubEnv("RATE_LIMIT_STORE", "supabase");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    let built = 0;
    initSharedRateLimitStore(() => {
      built += 1;
      return stubClient({ data: null, error: null }) as unknown as SupabaseClient;
    });
    expect(built).toBe(0);
  });

  it("swaps the global store when opted in with credentials, and the limiter routes through it", async () => {
    vi.stubEnv("RATE_LIMIT_STORE", "supabase");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "e2e-service-role-key");
    const client = stubClient({ data: { count: 9, reset_at: NOW + 60000 }, error: null });
    initSharedRateLimitStore(() => client as unknown as SupabaseClient);
    const result = await rateLimit("shared-key", 5, 60000, NOW);
    expect(result.ok).toBe(false);
    expect(result.remaining).toBe(0);
    expect((client as { rpc: ReturnType<typeof vi.fn> }).rpc).toHaveBeenCalled();
  });

  it("only initializes once, even when called again", async () => {
    vi.stubEnv("RATE_LIMIT_STORE", "memory");
    let built = 0;
    const build = () => {
      built += 1;
      return stubClient({ data: null, error: null }) as unknown as SupabaseClient;
    };
    initSharedRateLimitStore(build);
    initSharedRateLimitStore(build);
    expect(built).toBe(0);
  });
});
