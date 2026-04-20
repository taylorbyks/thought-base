import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IngestService } from "./ingest.js";
import { LightweightParser } from "../parsing/lightweight.js";
import { HashStore } from "../state/hash-store.js";
import { InMemoryEntityStore } from "../entities/in-memory-store.js";
import type { LLMProvider } from "../llm/provider.js";

function stubProvider(): LLMProvider {
  return {
    name: "stub",
    extractEntities: vi.fn(async (chunk) => ({
      entities: [
        {
          name: "Karl Popper",
          type: "person",
          contextSnippet: chunk.text.slice(0, 80),
          isPrimarySubject: true,
        },
        {
          name: "Falsifiability",
          type: "concept",
          contextSnippet: chunk.text.slice(0, 80),
          isPrimarySubject: false,
        },
      ],
      summary: "Popper on falsifiability.",
      tags: ["philosophy-of-science"],
    })),
    summarizeChunk: vi.fn(),
    classifyTags: vi.fn(),
    writeWikiPage: vi.fn(),
    writeTopicPage: vi.fn(),
    decideMerge: vi.fn(),
    answerQuestion: vi.fn(),
    updateIndex: vi.fn(),
    deepInsight: vi.fn(),
  } as unknown as LLMProvider;
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-ingest-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("IngestService (post-split)", () => {
  it("ingests a file once: entities stored, hash recorded, touched IDs returned", async () => {
    const file = join(dir, "popper.md");
    await writeFile(file, "Popper introduced falsifiability.");

    const provider = stubProvider();
    const entityStore = new InMemoryEntityStore();
    const hashStore = await HashStore.open(join(dir, "hashes.json"));
    const svc = new IngestService({
      parser: new LightweightParser(),
      provider,
      entityStore,
      hashStore,
    });

    const result = await svc.ingest(file);
    if (result.skipped) throw new Error(`unexpected skip: ${result.skipped}`);

    expect(result.entitiesTouched).toBe(2);
    expect(result.touchedEntityIds).toHaveLength(2);
    expect(result.chunks).toBe(1); // small file -> one LLM call, not chunked

    const persons = await entityStore.allOfType("person");
    expect(persons).toHaveLength(1);
    expect(persons[0]!.name).toBe("Karl Popper");
    expect(persons[0]!.mentionsCount).toBe(1);
    expect(hashStore.get(file)).toBeDefined();
  });

  it("skips unchanged files on second ingest (hash-based incremental)", async () => {
    const file = join(dir, "popper.md");
    await writeFile(file, "Popper introduced falsifiability.");

    const provider = stubProvider();
    const entityStore = new InMemoryEntityStore();
    const hashStore = await HashStore.open(join(dir, "hashes.json"));
    const svc = new IngestService({
      parser: new LightweightParser(),
      provider,
      entityStore,
      hashStore,
    });

    await svc.ingest(file);
    const first = (provider.extractEntities as ReturnType<typeof vi.fn>).mock.calls.length;

    const second = await svc.ingest(file);
    expect(second).toEqual({ skipped: "unchanged" });
    // No additional LLM call on the unchanged re-run.
    expect((provider.extractEntities as ReturnType<typeof vi.fn>).mock.calls.length).toBe(first);
  });

  it("re-ingests after content change (hash differs)", async () => {
    const file = join(dir, "popper.md");
    await writeFile(file, "Popper introduced falsifiability.");
    const provider = stubProvider();
    const entityStore = new InMemoryEntityStore();
    const hashStore = await HashStore.open(join(dir, "hashes.json"));
    const svc = new IngestService({
      parser: new LightweightParser(),
      provider,
      entityStore,
      hashStore,
    });
    await svc.ingest(file);

    await writeFile(file, "Popper also discussed historicism.");
    const result = await svc.ingest(file);
    expect(result.skipped).toBeUndefined();
    // Entity dedupes — still 1 person record, but 2 mentions now.
    const persons = await entityStore.allOfType("person");
    expect(persons).toHaveLength(1);
    expect(persons[0]!.mentionsCount).toBe(2);
  });

  it("skips non-whitelisted files without calling the LLM", async () => {
    const file = join(dir, "script.ts");
    await writeFile(file, "console.log('hi');");
    const provider = stubProvider();
    const entityStore = new InMemoryEntityStore();
    const hashStore = await HashStore.open(join(dir, "hashes.json"));
    const svc = new IngestService({
      parser: new LightweightParser(),
      provider,
      entityStore,
      hashStore,
    });

    const result = await svc.ingest(file);
    expect(result).toEqual({ skipped: "extension-not-whitelisted" });
    expect(provider.extractEntities).not.toHaveBeenCalled();
  });

  it("falls back to chunked LLM calls when text exceeds perFileCharLimit", async () => {
    const file = join(dir, "big.md");
    const big = "# A\n\n" + "word ".repeat(50_000); // ~250k chars
    await writeFile(file, big);

    const provider = stubProvider();
    const entityStore = new InMemoryEntityStore();
    const hashStore = await HashStore.open(join(dir, "hashes.json"));
    const svc = new IngestService({
      parser: new LightweightParser(),
      provider,
      entityStore,
      hashStore,
      perFileCharLimit: 100_000, // force chunked path
    });

    const result = await svc.ingest(file);
    if (result.skipped) throw new Error(`skipped: ${result.skipped}`);
    expect(result.chunks).toBeGreaterThan(1);
    expect((provider.extractEntities as ReturnType<typeof vi.fn>).mock.calls.length).toBe(result.chunks);
  });
});
