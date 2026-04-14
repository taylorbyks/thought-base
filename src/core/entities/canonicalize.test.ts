import { describe, it, expect } from "vitest";
import { canonicalize } from "./canonicalize.js";

describe("canonicalize", () => {
  it("returns the same canonical key for trivially different surface forms of the same person", () => {
    // Hard rule from §5.2: "lowercase, strip honorifics, normalize punctuation, token-sort".
    // If the canonical key doesn't collide for these, reconciliation can't dedupe them and we
    // end up with N entities for one person.
    expect(canonicalize({ name: "Dr. Karl Popper", type: "person" })).toBe(
      canonicalize({ name: "karl  popper", type: "person" }),
    );
  });

  it("keeps different entity types distinct even with identical surface names", () => {
    // "Popper" (person) vs "Popper" (work) should not merge — they live in different namespaces.
    expect(canonicalize({ name: "Popper", type: "person" })).not.toBe(
      canonicalize({ name: "Popper", type: "work" }),
    );
  });

  it("does NOT token-sort non-person entities (word order is meaningful)", () => {
    // "Principles of Optics" and "Optics of Principles" are different works.
    // For persons we want "Karl Popper" == "Popper Karl", but for works we don't.
    expect(canonicalize({ name: "Principles of Optics", type: "work" })).not.toBe(
      canonicalize({ name: "Optics of Principles", type: "work" }),
    );
  });
});
