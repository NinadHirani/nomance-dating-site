import { describe, it, expect, beforeEach } from "vitest";
import { rateLimit, sweepRateLimits } from "@/lib/rate-limit";

describe("rateLimit", () => {
  beforeEach(() => sweepRateLimits());

  it("allows calls under the limit", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await rateLimit("k", 5, 60000, 1000)).ok).toBe(true);
    }
  });

  it("blocks calls beyond the limit within the window", async () => {
    for (let i = 0; i < 5; i++) rateLimit("k2", 5, 60000, 1000);
    expect((await rateLimit("k2", 5, 60000, 2000)).ok).toBe(false);
  });

  it("resets after the window elapses", async () => {
    for (let i = 0; i < 3; i++) rateLimit("k3", 3, 1000, 1000);
    expect((await rateLimit("k3", 3, 1000, 2500)).ok).toBe(true);
  });

  it("keys are independent", async () => {
    for (let i = 0; i < 3; i++) rateLimit("a", 3, 60000, 1000);
    expect((await rateLimit("b", 3, 60000, 1000)).ok).toBe(true);
  });
});
