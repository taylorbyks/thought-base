import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LightweightParser } from "./lightweight.js";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-parser-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("LightweightParser", () => {
  it("parses a markdown file to plain text preserving its body", async () => {
    const path = join(dir, "note.md");
    const body = "# Hello\n\nThis is a note about **Popper**.";
    await writeFile(path, body, "utf8");

    const parser = new LightweightParser();
    expect(parser.supports(path)).toBe(true);
    const doc = await parser.parse(path);

    expect(doc.format).toBe("markdown");
    expect(doc.text).toContain("Hello");
    expect(doc.text).toContain("Popper");
    expect(doc.producedBy).toBe("lightweight");
  });

  it("parses source code files like .py and .ts as plain text", async () => {
    const py = join(dir, "main.py");
    await writeFile(py, "def hello():\n    return 'world'\n", "utf8");
    const ts = join(dir, "app.ts");
    await writeFile(ts, "export const x = 1;\n", "utf8");

    const parser = new LightweightParser();
    expect(parser.supports(py)).toBe(true);
    expect(parser.supports(ts)).toBe(true);

    const pyDoc = await parser.parse(py);
    expect(pyDoc.format).toBe("plain");
    expect(pyDoc.text).toContain("def hello");

    const tsDoc = await parser.parse(ts);
    expect(tsDoc.format).toBe("plain");
    expect(tsDoc.text).toContain("export const x");
  });

  it("does not claim support for unknown extensions", () => {
    const parser = new LightweightParser();
    expect(parser.supports("/tmp/mystery.xyz")).toBe(false);
  });
});
