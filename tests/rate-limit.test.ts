import { describe, it, expect, beforeEach } from "vitest";
import { rateLimit, sweepRateLimits } from "@/lib/rate-limit";

describe("rateLimit", () => {
  beforeEach(() => sweepRateLimits());

  it("allows calls under the limit", () => {
    for (let i = 0; i < 5; i++) {
      expect(rateLimit("k", 5, 60000, 1000).ok).toBe(true);
    }
  });

  it("blocks calls beyond the limit within the window", () => {
    for (let i = 0; i < 5; i++) rateLimit("k2", 5, 60000, 1000);
    expect(rateLimit("k2", 5, 60000, 2000).ok).toBe(false);
  });

  it("resets after the window elapses", () => {
    for (let i = 0; i < 3; i++) rateLimit("k3", 3, 1000, 1000);
    expect(rateLimit("k3", 3, 1000, 2500).ok).toBe(true);
  });

  it("keys are independent", () => {
    for (let i = 0; i < 3; i++) rateLimit("a", 3, 60000, 1000);
    expect(rateLimit("b", 3, 60000, 1000).ok).toBe(true);
  });
});
