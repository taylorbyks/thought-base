import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileEntityStore } from "./file-store.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-es-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("FileEntityStore", () => {
  it("upsert dedupes by canonical + type across calls", async () => {
    const store = await FileEntityStore.open(join(dir, "e.json"));
    const a = await store.upsert({ name: "Dr. Karl Popper", type: "person" });
    const b = await store.upsert({ name: "karl  popper", type: "person" });
    expect(b.id).toBe(a.id);
    const persons = await store.allOfType("person");
    expect(persons).toHaveLength(1);
  });

  it("persists records and mentions across re-opens (filesystem is the source of truth)", async () => {
    const path = join(dir, "e.json");
    const a = await FileEntityStore.open(path);
    const e = await a.upsert({ name: "Popper", type: "person" });
    await a.incrementMentions(e.id, 1);
    await a.recordMention({
      entityId: e.id,
      sourceFileId: "sha1",
      chunkId: "sha1:1",
      contextSnippet: "Popper argued that...",
      isPrimarySubject: true,
    });
    await a.save();

    const b = await FileEntityStore.open(path);
    const persons = await b.allOfType("person");
    expect(persons).toHaveLength(1);
    expect(persons[0]!.mentionsCount).toBe(1);
    expect(await b.distinctFileCount(e.id)).toBe(1);
    expect(await b.hasPrimarySubject(e.id)).toBe(true);
  });

  it("distinctFileCount counts unique source files, not total mentions", async () => {
    const store = await FileEntityStore.open(join(dir, "e.json"));
    const e = await store.upsert({ name: "Popper", type: "person" });
    // Same entity mentioned twice in file A, once in file B → distinct = 2.
    await store.recordMention({
      entityId: e.id,
      sourceFileId: "fA",
      chunkId: "fA:1",
      contextSnippet: "",
      isPrimarySubject: false,
    });
    await store.recordMention({
      entityId: e.id,
      sourceFileId: "fA",
      chunkId: "fA:2",
      contextSnippet: "",
      isPrimarySubject: false,
    });
    await store.recordMention({
      entityId: e.id,
      sourceFileId: "fB",
      chunkId: "fB:1",
      contextSnippet: "",
      isPrimarySubject: true,
    });
    expect(await store.distinctFileCount(e.id)).toBe(2);
    expect(await store.hasPrimarySubject(e.id)).toBe(true);
  });

  it("opens from a missing file as an empty store (first-run path)", async () => {
    const store = await FileEntityStore.open(join(dir, "nope.json"));
    expect(await store.allOfType("person")).toHaveLength(0);
  });
});
