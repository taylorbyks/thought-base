import { describe, it, expect, vi } from "vitest";
import { ParserChain } from "./chain.js";
import type { DocumentParser, ParsedDocument } from "./parser.js";

function parser(name: string, opts: {
  supports: (p: string) => boolean;
  parse: (p: string) => Promise<ParsedDocument>;
}): DocumentParser {
  return { name, ...opts };
}

describe("ParserChain", () => {
  it("uses the first parser that supports the file", async () => {
    const a = parser("a", {
      supports: () => true,
      parse: vi.fn(async () => ({ text: "from-a", format: "markdown" as const, producedBy: "a" })),
    });
    const b = parser("b", {
      supports: () => true,
      parse: vi.fn(async () => ({ text: "from-b", format: "markdown" as const, producedBy: "b" })),
    });
    const chain = new ParserChain([a, b]);
    const result = await chain.parse("/some.pdf");
    expect(result.text).toBe("from-a");
    expect(b.parse).not.toHaveBeenCalled();
  });

  it("falls back to the next parser when the first throws", async () => {
    const a = parser("a", {
      supports: () => true,
      parse: vi.fn(async () => {
        throw new Error("a failed");
      }),
    });
    const b = parser("b", {
      supports: () => true,
      parse: vi.fn(async () => ({ text: "from-b", format: "markdown" as const, producedBy: "b" })),
    });
    const chain = new ParserChain([a, b]);
    const result = await chain.parse("/some.pdf");
    expect(result.text).toBe("from-b");
  });

  it("skips parsers that don't support the file", async () => {
    const pdfOnly = parser("pdf-only", {
      supports: (p) => p.endsWith(".pdf"),
      parse: vi.fn(async () => ({ text: "never", format: "markdown" as const, producedBy: "pdf" })),
    });
    const fallback = parser("any", {
      supports: () => true,
      parse: vi.fn(async () => ({ text: "md-fallback", format: "markdown" as const, producedBy: "any" })),
    });
    const chain = new ParserChain([pdfOnly, fallback]);
    const result = await chain.parse("/note.md");
    expect(result.text).toBe("md-fallback");
    expect(pdfOnly.parse).not.toHaveBeenCalled();
  });

  it("throws a helpful error when NO parser supports the file", async () => {
    const pdfOnly = parser("pdf-only", {
      supports: (p) => p.endsWith(".pdf"),
      parse: vi.fn(),
    });
    const chain = new ParserChain([pdfOnly]);
    await expect(chain.parse("/note.xyz")).rejects.toThrow(/no parser handled/i);
  });

  it("supports() returns true iff at least one inner parser does", () => {
    const pdfOnly = parser("pdf", {
      supports: (p) => p.endsWith(".pdf"),
      parse: vi.fn(),
    });
    const chain = new ParserChain([pdfOnly]);
    expect(chain.supports("/x.pdf")).toBe(true);
    expect(chain.supports("/x.md")).toBe(false);
  });
});
