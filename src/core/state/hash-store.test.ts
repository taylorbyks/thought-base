import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HashStore } from "./hash-store.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-hashstore-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("HashStore", () => {
  it("returns undefined for unknown paths and records what we set", async () => {
    const store = await HashStore.open(join(dir, "hashes.json"));
    expect(store.get("/x.md")).toBeUndefined();
    store.set("/x.md", "abc");
    expect(store.get("/x.md")).toBe("abc");
  });

  it("unchanged() is true only when the recorded hash matches the current one", async () => {
    const store = await HashStore.open(join(dir, "hashes.json"));
    store.set("/x.md", "abc");
    expect(store.unchanged("/x.md", "abc")).toBe(true);
    expect(store.unchanged("/x.md", "def")).toBe(false);
    expect(store.unchanged("/new.md", "abc")).toBe(false);
  });

  it("persists atomically across re-opens (saves to disk, new instance sees the data)", async () => {
    const path = join(dir, "hashes.json");
    const a = await HashStore.open(path);
    a.set("/a.md", "h1");
    a.set("/b.pdf", "h2");
    await a.save();
    const b = await HashStore.open(path);
    expect(b.get("/a.md")).toBe("h1");
    expect(b.get("/b.pdf")).toBe("h2");
    expect(b.size()).toBe(2);
  });

  it("tolerates a missing file on open (fresh empty store)", async () => {
    const store = await HashStore.open(join(dir, "never-created.json"));
    expect(store.size()).toBe(0);
  });

  it("tolerates a corrupt file on open (resets to empty instead of throwing)", async () => {
    const path = join(dir, "hashes.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path, "not json {{{");
    const store = await HashStore.open(path);
    expect(store.size()).toBe(0);
  });

  it("save() writes well-formed JSON that humans can diff", async () => {
    const path = join(dir, "hashes.json");
    const store = await HashStore.open(path);
    store.set("/a.md", "h1");
    await store.save();
    const raw = await readFile(path, "utf8");
    expect(JSON.parse(raw)).toEqual({ "/a.md": "h1" });
    expect(raw).toContain("\n"); // pretty-printed
  });
});
