import { describe, it, expect } from "vitest";
import { estimateCost, DEFAULT_PRICING, DEFAULT_TIER_MIX } from "./estimate.js";
import type { ScanResult } from "./scan.js";

const scan: ScanResult = {
  totalFiles: 100,
  matchedFiles: 100,
  byExtension: { ".md": 100 },
  estimatedTokens: 1_000_000,
  totalBytes: 4_000_000,
  skipped: { tooLarge: 0, nonWhitelisted: 0, excludedDir: 0 },
};

describe("estimateCost", () => {
  it("totals tier 0 = free, tier 1 = GLM, tier 2 = Claude Sonnet for a standard scan", () => {
    const est = estimateCost(scan);
    expect(est.tier0.usd).toBe(0);
    expect(est.tier1.inputTokens).toBe(scan.estimatedTokens);
    const expectedT1 =
      (Math.ceil(scan.estimatedTokens * DEFAULT_TIER_MIX.tier1InputRatio) *
        DEFAULT_PRICING.glm.inputPerMillion +
        Math.ceil(scan.estimatedTokens * DEFAULT_TIER_MIX.tier1OutputRatio) *
          DEFAULT_PRICING.glm.outputPerMillion) /
      1_000_000;
    expect(est.tier1.usd).toBeCloseTo(expectedT1, 6);
    expect(est.tier2.usd).toBeGreaterThan(0);
    // Total is sum of tiers.
    expect(est.totalUsd).toBeCloseTo(est.tier0.usd + est.tier1.usd + est.tier2.usd, 6);
  });

  it("scales linearly with input token count", () => {
    const bigger: ScanResult = { ...scan, estimatedTokens: 2_000_000, totalBytes: 8_000_000 };
    const a = estimateCost(scan);
    const b = estimateCost(bigger);
    expect(b.totalUsd / a.totalUsd).toBeCloseTo(2, 2);
  });
});
