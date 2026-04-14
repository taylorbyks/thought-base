import { describe, it, expect, vi } from "vitest";
import { reconcile } from "./reconcile.js";
import type { EntityRecord } from "./reconcile.js";

const popper: EntityRecord = {
  id: "e_popper",
  name: "Karl Popper",
  type: "person",
  canonical: "person:karl popper",
  mentionsCount: 5,
};

describe("reconcile", () => {
  it("returns an exact match when the canonical key is already in the registry", async () => {
    // Stage 1: exact canonical match. No fuzzy, no LLM. Cheapest path.
    const result = await reconcile(
      { name: "Dr. Karl Popper", type: "person" },
      [popper],
    );
    expect(result).toEqual({ kind: "match", id: "e_popper", stage: "exact" });
  });

  it("returns a new-entity result when no existing entity is remotely similar", async () => {
    // Stage 1 miss + stage 2 miss (way below fuzzy threshold) → brand new entity.
    const arbitrator = vi.fn();
    const result = await reconcile(
      { name: "Imre Lakatos", type: "person" },
      [popper],
      { arbitrator },
    );
    expect(result).toEqual({ kind: "new" });
    expect(arbitrator).not.toHaveBeenCalled();
  });

  it("links via fuzzy match above 0.85 token-sort ratio (one-char typo)", async () => {
    // Stage 2: minor typo → high similarity → link without calling the LLM.
    const arbitrator = vi.fn();
    const result = await reconcile(
      { name: "Karl Poper", type: "person" }, // one dropped 'p'
      [popper],
      { arbitrator },
    );
    expect(result.kind).toBe("match");
    if (result.kind === "match") {
      expect(result.id).toBe("e_popper");
      expect(result.stage).toBe("fuzzy");
    }
    expect(arbitrator).not.toHaveBeenCalled();
  });

  it("calls the arbitrator for grey-zone similarity (shared surname, different person)", async () => {
    // Stage 3: ambiguous → ask Tier 2 Sonnet. Here arbitrator says "different person".
    const arbitrator = vi.fn(async () => ({
      same: false,
      confidence: 0.9,
      reasoning: "Different first names, context suggests sibling",
    }));
    const result = await reconcile(
      { name: "Friedrich Popper", type: "person" },
      [popper],
      { arbitrator },
    );
    expect(arbitrator).toHaveBeenCalledOnce();
    expect(result).toEqual({ kind: "new" });
  });

  it("links via arbitrated match when arbitrator confirms same entity", async () => {
    const arbitrator = vi.fn(async () => ({
      same: true,
      chosenId: "e_popper",
      confidence: 0.95,
      reasoning: "Same person, informal reference",
    }));
    const result = await reconcile(
      { name: "K. Popper", type: "person" },
      [popper],
      { arbitrator },
    );
    expect(result).toMatchObject({
      kind: "match",
      id: "e_popper",
      stage: "arbitrated",
      confidence: 0.95,
    });
  });
});
