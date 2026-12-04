import { describe, it, expect } from "vitest";
import { scoreMatch, rankProfiles, getQualityMultiplier } from "@/lib/matching";

describe("scoreMatch", () => {
  it("scores identical intent and values highest", () => {
    const viewer = { id: "v", intent: "long_term", values: ["honesty", "growth"] };
    const best = { id: "b", intent: "long_term", values: ["honesty", "growth"], quality_score: 100 };
    const worst = { id: "w", intent: "casual", values: ["chaos"], quality_score: 80 };
    expect(scoreMatch(viewer, best)).toBeGreaterThan(scoreMatch(viewer, worst));
  });

  it("never exceeds the quality multiplier ceiling", () => {
    const viewer = { id: "v", intent: "dating", values: ["a", "b"] };
    const candidate = { id: "c", intent: "dating", values: ["a", "b"], quality_score: 500 };
    expect(scoreMatch(viewer, candidate)).toBeLessThanOrEqual(0.8 * 1.2);
  });
});

describe("getQualityMultiplier", () => {
  it("stays within 0.8 and 1.2", () => {
    expect(getQualityMultiplier(0)).toBe(0.8);
    expect(getQualityMultiplier(100)).toBe(1.0);
    expect(getQualityMultiplier(1000)).toBe(1.2);
  });
});

describe("rankProfiles", () => {
  it("returns candidates sorted best-first", () => {
    const viewer = { id: "v", intent: "long_term", values: ["honesty"] };
    const candidates = [
      { id: "1", intent: "casual", values: ["x"], quality_score: 50 },
      { id: "2", intent: "long_term", values: ["honesty"], quality_score: 120 },
      { id: "3", intent: "long_term", values: [], quality_score: 100 },
    ];
    const ranked = rankProfiles(viewer, candidates);
    expect(ranked[0].id).toBe("2");
  });
});
