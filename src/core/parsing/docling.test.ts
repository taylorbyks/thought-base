import { describe, it, expect, vi } from "vitest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DoclingParser } from "./docling.js";

describe("DoclingParser", () => {
  it("supports PDF, DOCX, HTML, EPUB — not markdown/txt", () => {
    const p = new DoclingParser({ exec: vi.fn() });
    expect(p.supports("/x.pdf")).toBe(true);
    expect(p.supports("/x.docx")).toBe(true);
    expect(p.supports("/x.html")).toBe(true);
    expect(p.supports("/x.htm")).toBe(true);
    expect(p.supports("/x.epub")).toBe(true);
    expect(p.supports("/x.md")).toBe(false);
    expect(p.supports("/x.txt")).toBe(false);
    expect(p.supports("/x.xyz")).toBe(false);
  });

  it("shells out with the right args, reads the emitted .md, returns sanitized text", async () => {
    const exec = vi.fn(async ({ filePath, outputDir }) => {
      // Simulate docling writing an .md file into outputDir.
      const stem = filePath
        .split("/")
        .pop()!
        .replace(/\.[^.]+$/, "");
      await writeFile(join(outputDir, `${stem}.md`), "# Structured Output\n\nFrom docling.");
    });
    const parser = new DoclingParser({ exec });
    const result = await parser.parse("/fake/path/paper.pdf");
    expect(result.text).toContain("Structured Output");
    expect(result.format).toBe("pdf");
    expect(result.producedBy).toBe("docling");
    expect(exec).toHaveBeenCalledOnce();
    const args = exec.mock.calls[0]![0];
    expect(args.filePath).toBe("/fake/path/paper.pdf");
    expect(args.outputDir).toMatch(/tb-docling-/);
  });

  it("throws when docling's exec fails (so ParserChain can fall back)", async () => {
    const exec = vi.fn(async () => {
      throw new Error("docling exited 1");
    });
    const parser = new DoclingParser({ exec });
    await expect(parser.parse("/x.pdf")).rejects.toThrow(/docling exited 1/);
  });

  it("falls back to the first .md in output dir when filename-mangling breaks lookup", async () => {
    const exec = vi.fn(async ({ outputDir }) => {
      // Docling sometimes mangles weird filenames — write under a different name.
      await writeFile(join(outputDir, "alt-name.md"), "alt body");
    });
    const parser = new DoclingParser({ exec });
    const result = await parser.parse("/weird file — name.pdf");
    expect(result.text).toBe("alt body");
  });
});
