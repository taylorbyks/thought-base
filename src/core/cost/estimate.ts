import type { ScanResult } from "./scan.js";

export interface ProviderPrice {
  inputPerMillion: number;
  outputPerMillion: number;
}

export interface Pricing {
  glm: ProviderPrice;
  claudeSonnet: ProviderPrice;
  claudeOpus: ProviderPrice;
}

/**
 * Default prices (USD per million tokens). Approximate v1 estimates —
 * surface in Settings so the user can override if pricing changes.
 */
export const DEFAULT_PRICING: Pricing = {
  glm: { inputPerMillion: 0.6, outputPerMillion: 2.2 },
  claudeSonnet: { inputPerMillion: 3.0, outputPerMillion: 15.0 },
  claudeOpus: { inputPerMillion: 15.0, outputPerMillion: 75.0 },
};

/**
 * Heuristic ratios used to turn a corpus scan into tier-specific cost estimates.
 * - Tier 1 extraction sees essentially the full corpus once (input ~= totalTokens).
 *   Output is short JSON — roughly 10% of input.
 * - Tier 2 page authoring covers a subset (entities crossing the §5.2 threshold),
 *   estimated at ~0.25× input of tier 1, and output is long prose (~50% of input).
 */
export interface TierMix {
  tier1InputRatio: number;
  tier1OutputRatio: number;
  tier2InputRatio: number;
  tier2OutputRatio: number;
}

export const DEFAULT_TIER_MIX: TierMix = {
  tier1InputRatio: 1.0,
  tier1OutputRatio: 0.1,
  tier2InputRatio: 0.25,
  tier2OutputRatio: 0.5,
};

export interface TierCost {
  inputTokens: number;
  outputTokens: number;
  usd: number;
}

export interface CostEstimate {
  tier0: { usd: 0 };
  tier1: TierCost;
  tier2: TierCost;
  totalUsd: number;
  /** Savings when prompt caching is in effect; 0 for v1 estimates. */
  cachingSavingsUsd: number;
}

function priceFor(input: number, output: number, p: ProviderPrice): number {
  return (input * p.inputPerMillion + output * p.outputPerMillion) / 1_000_000;
}

export function estimateCost(
  scan: ScanResult,
  opts: { pricing?: Pricing; mix?: TierMix } = {},
): CostEstimate {
  const pricing = opts.pricing ?? DEFAULT_PRICING;
  const mix = opts.mix ?? DEFAULT_TIER_MIX;

  const tokens = scan.estimatedTokens;
  const t1In = Math.ceil(tokens * mix.tier1InputRatio);
  const t1Out = Math.ceil(tokens * mix.tier1OutputRatio);
  const t2In = Math.ceil(tokens * mix.tier2InputRatio);
  const t2Out = Math.ceil(tokens * mix.tier2OutputRatio);

  const tier1: TierCost = {
    inputTokens: t1In,
    outputTokens: t1Out,
    usd: priceFor(t1In, t1Out, pricing.glm),
  };
  const tier2: TierCost = {
    inputTokens: t2In,
    outputTokens: t2Out,
    usd: priceFor(t2In, t2Out, pricing.claudeSonnet),
  };
  const totalUsd = tier1.usd + tier2.usd;
  return { tier0: { usd: 0 }, tier1, tier2, totalUsd, cachingSavingsUsd: 0 };
}
