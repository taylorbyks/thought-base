import { describe, it, expect } from "vitest";
import { chunk } from "./chunker.js";

describe("chunk", () => {
  it("returns a single chunk when the text fits under the target size", () => {
    // §5.2 step 2: split "only if the full text exceeds a single Tier 1 call".
    const result = chunk("a small note", { targetTokens: 1500 });
    expect(result).toHaveLength(1);
    expect(result[0]!.text).toBe("a small note");
    expect(result[0]!.ordinal).toBe(1);
  });

  it("splits a long document on markdown heading boundaries first", () => {
    // Build a doc of three level-2 sections each well over the target.
    // Chunker should produce at least 3 chunks and none should span two headings.
    const body = (title: string, pad: string) => `## ${title}\n\n${pad}`;
    const paragraph = "Lorem ipsum dolor sit amet. ".repeat(200); // ~5600 chars → ~1400 tokens
    const text = [
      "# Intro\n\npreamble",
      body("Alpha", paragraph),
      body("Beta", paragraph),
      body("Gamma", paragraph),
    ].join("\n\n");

    const result = chunk(text, { targetTokens: 400 });
    expect(result.length).toBeGreaterThanOrEqual(3);
    // No chunk contains two different ## headings.
    for (const c of result) {
      const h2Count = (c.text.match(/^## /gm) ?? []).length;
      expect(h2Count).toBeLessThanOrEqual(1);
    }
    // Ordinals are 1-based and strictly increasing.
    for (let i = 0; i < result.length; i++) {
      expect(result[i]!.ordinal).toBe(i + 1);
    }
  });
});
