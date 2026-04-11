import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashFile } from "./hash.js";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-hash-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("hashFile", () => {
  it("produces the same hash for identical content regardless of path", async () => {
    // §5.3 "file identity is content hash, not path" — rename/move should be free.
    const a = join(dir, "a.md");
    const b = join(dir, "nested/b.md");
    await writeFile(a, "same body\n");
    await writeFile(b.replace("b.md", ""), "").catch(() => undefined);
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(dir, "nested"), { recursive: true });
    await writeFile(b, "same body\n");

    const [ha, hb] = await Promise.all([hashFile(a), hashFile(b)]);
    expect(ha).toBe(hb);
  });

  it("produces different hashes when content differs", async () => {
    const a = join(dir, "x.md");
    const b = join(dir, "y.md");
    await writeFile(a, "one");
    await writeFile(b, "two");
    const [ha, hb] = await Promise.all([hashFile(a), hashFile(b)]);
    expect(ha).not.toBe(hb);
  });
});
