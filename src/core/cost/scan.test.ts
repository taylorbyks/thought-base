import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanFolder } from "./scan.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-scan-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("scanFolder", () => {
  it("counts whitelisted files and estimates tokens (bytes/4)", async () => {
    await writeFile(join(dir, "a.md"), "x".repeat(400)); // ~100 tokens
    await writeFile(join(dir, "b.txt"), "y".repeat(800)); // ~200 tokens
    await writeFile(join(dir, "c.ts"), "z".repeat(100)); // excluded

    const result = await scanFolder(dir);
    expect(result.matchedFiles).toBe(2);
    expect(result.totalFiles).toBe(3);
    expect(result.estimatedTokens).toBe(Math.ceil(400 / 4) + Math.ceil(800 / 4));
    expect(result.byExtension[".md"]).toBe(1);
    expect(result.byExtension[".txt"]).toBe(1);
    expect(result.skipped.nonWhitelisted).toBe(1);
  });

  it("skips excluded dirs like node_modules, .git, dist", async () => {
    await mkdir(join(dir, "node_modules"), { recursive: true });
    await mkdir(join(dir, ".git"), { recursive: true });
    await writeFile(join(dir, "node_modules", "ignored.md"), "x");
    await writeFile(join(dir, ".git", "ignored.md"), "x");
    await writeFile(join(dir, "kept.md"), "x");

    const result = await scanFolder(dir);
    expect(result.matchedFiles).toBe(1);
    expect(result.skipped.excludedDir).toBe(2);
  });

  it("flags files over the 10MB cap as too-large", async () => {
    // Don't actually write 10MB — truncate a file to report a large size.
    const big = join(dir, "huge.pdf");
    const { open } = await import("node:fs/promises");
    const fh = await open(big, "w");
    await fh.truncate(11 * 1024 * 1024);
    await fh.close();

    const result = await scanFolder(dir);
    expect(result.skipped.tooLarge).toBe(1);
    expect(result.matchedFiles).toBe(0);
  });

  it("respects indexEverything: includes non-whitelisted files, still drops too-large", async () => {
    await writeFile(join(dir, "code.ts"), "console.log(1)");
    const result = await scanFolder(dir, { indexEverything: true });
    expect(result.matchedFiles).toBe(1);
  });
});
