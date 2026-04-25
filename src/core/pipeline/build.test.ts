import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, writeFile, rm, mkdir, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BuildRunner } from "./build.js";
import type { LLMProvider, ExtractedEntity } from "../llm/provider.js";

let sourceDir: string;
beforeEach(async () => {
  sourceDir = await mkdtemp(join(tmpdir(), "tb-build-"));
});
afterEach(async () => {
  await rm(sourceDir, { recursive: true, force: true });
});

function stubProvider(entitiesByFile: Map<string, ExtractedEntity[]>): LLMProvider {
  return {
    name: "stub",
    extractEntities: vi.fn(async (chunk) => {
      // Identify the file by the first 40 chars of text (unique per test setup).
      const entities = [...entitiesByFile.values()][0] ?? [];
      for (const [marker, es] of entitiesByFile) {
        if (chunk.text.includes(marker)) return { entities: es, summary: "s", tags: [] };
      }
      return { entities, summary: "s", tags: [] };
    }),
    summarizeChunk: vi.fn(),
    classifyTags: vi.fn(),
    writeWikiPage: vi.fn(async (draft) => `# ${draft.title}\n\nAuto-generated body.`),
    writeTopicPage: vi.fn(async (draft) => `# ${draft.title}\n\nTopic synthesis.`),
    decideMerge: vi.fn(),
    answerQuestion: vi.fn(),
    updateIndex: vi.fn(async () => "- stub index\n"),
    deepInsight: vi.fn(),
  } as unknown as LLMProvider;
}

describe("BuildRunner", () => {
  it("end-to-end: walks source, ingests files, authors pages, writes index.md", async () => {
    await writeFile(
      join(sourceDir, "popper.md"),
      "MARKER_POPPER\nKarl Popper introduced falsifiability.",
    );
    const provider = stubProvider(
      new Map([
        [
          "MARKER_POPPER",
          [
            {
              name: "Karl Popper",
              type: "person",
              contextSnippet: "Popper...",
              isPrimarySubject: true,
            },
          ],
        ],
      ]),
    );

    const vaultRoot = join(sourceDir, ".thoughtbase");
    const runner = new BuildRunner();
    const result = await runner.run({ sourceDir, vaultRoot, provider });

    expect(result.ingested).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.failed).toBe(0);
    expect(result.pagesAuthored).toBe(1);

    // Page exists with slug.
    const pagePath = join(vaultRoot, "wiki", "concepts", "karl-popper.md");
    await expect(access(pagePath)).resolves.toBeUndefined();
    const pageBody = await readFile(pagePath, "utf8");
    expect(pageBody).toContain("Auto-generated body.");
    expect(pageBody).toMatch(/title: Karl Popper/);

    // Index.md written.
    await expect(access(join(vaultRoot, "wiki", "concepts", "index.md"))).resolves.toBeUndefined();
    // State persisted.
    await expect(access(join(vaultRoot, "state", "hashes.json"))).resolves.toBeUndefined();
    await expect(access(join(vaultRoot, "state", "entities.json"))).resolves.toBeUndefined();
  });

  it("second run with no changes is a pure no-op (all files skip as unchanged)", async () => {
    await writeFile(join(sourceDir, "popper.md"), "MARKER_POPPER\nKarl Popper text.");
    const provider = stubProvider(
      new Map([
        [
          "MARKER_POPPER",
          [
            {
              name: "Karl Popper",
              type: "person",
              contextSnippet: "...",
              isPrimarySubject: true,
            },
          ],
        ],
      ]),
    );
    const vaultRoot = join(sourceDir, ".thoughtbase");
    const runner = new BuildRunner();

    await runner.run({ sourceDir, vaultRoot, provider });
    const extractCallsAfterFirst = (provider.extractEntities as ReturnType<typeof vi.fn>).mock.calls.length;

    const second = await runner.run({ sourceDir, vaultRoot, provider });
    expect(second.skipped).toBe(1);
    expect(second.ingested).toBe(0);
    // No new extract calls.
    expect((provider.extractEntities as ReturnType<typeof vi.fn>).mock.calls.length).toBe(extractCallsAfterFirst);
  });

  it("self-heals: re-runs author pass for entities whose page is missing on disk, even when no source changed", async () => {
    // Simulate the real-world scenario the user hit:
    // 1. First build ingests files and authors most pages, but `writeWikiPage`
    //    fails for one entity (e.g. claude -p timed out).
    // 2. Second build sees the source files unchanged (hash skip) — without
    //    self-heal, the failed page would never be retried.

    await writeFile(join(sourceDir, "popper.md"), "MARKER_POPPER\nKarl Popper writes.");
    const vaultRoot = join(sourceDir, ".thoughtbase");

    // Provider whose writeWikiPage fails for the entire first run (so the
    // outer withRetry gives up), then succeeds on the second run's call.
    // withRetry default is 3 attempts, so we fail attempts 1-3 and succeed
    // from attempt 4 onward.
    let pageCalls = 0;
    const provider: LLMProvider = {
      name: "stub",
      extractEntities: vi.fn(async () => ({
        entities: [
          {
            name: "Karl Popper",
            type: "person",
            contextSnippet: "Popper",
            isPrimarySubject: true,
          },
        ],
        summary: "s",
        tags: [],
      })),
      summarizeChunk: vi.fn(),
      classifyTags: vi.fn(),
      writeWikiPage: vi.fn(async (draft) => {
        pageCalls++;
        if (pageCalls <= 3) {
          throw new Error(`simulated timeout, attempt ${pageCalls}`);
        }
        return `# ${draft.title}\n\nRecovered body.`;
      }),
      writeTopicPage: vi.fn(async () => "topic"),
      decideMerge: vi.fn(),
      answerQuestion: vi.fn(),
      updateIndex: vi.fn(async () => "- stub\n"),
      deepInsight: vi.fn(),
    } as unknown as LLMProvider;

    const runner = new BuildRunner();

    // First run: ingest succeeds, page authoring fails.
    const first = await runner.run({ sourceDir, vaultRoot, provider });
    expect(first.ingested).toBe(1);
    expect(first.pagesAuthored).toBe(0); // page failed
    const pagePath = join(vaultRoot, "wiki", "concepts", "karl-popper.md");
    await expect(access(pagePath)).rejects.toThrow(); // missing on disk

    // Second run: source unchanged → ingest skips. Self-heal MUST notice the
    // missing page and retry pageWriter for the still-pending entity.
    const second = await runner.run({ sourceDir, vaultRoot, provider });
    expect(second.skipped).toBe(1);
    expect(second.ingested).toBe(0);
    expect(second.pagesAuthored).toBe(1); // self-healed
    await expect(access(pagePath)).resolves.toBeUndefined();
    const body = await readFile(pagePath, "utf8");
    expect(body).toContain("Recovered body.");
  });

  it("never walks into the vault dir (avoids self-ingesting the wiki)", async () => {
    await writeFile(join(sourceDir, "real.md"), "MARKER_POPPER\nreal source file");
    const vaultRoot = join(sourceDir, ".thoughtbase");
    await mkdir(join(vaultRoot, "wiki", "concepts"), { recursive: true });
    await writeFile(join(vaultRoot, "wiki", "concepts", "existing.md"), "# Existing\nshould not be ingested");

    const provider = stubProvider(
      new Map([
        [
          "MARKER_POPPER",
          [
            {
              name: "Karl Popper",
              type: "person",
              contextSnippet: "...",
              isPrimarySubject: true,
            },
          ],
        ],
      ]),
    );
    const runner = new BuildRunner();
    const result = await runner.run({ sourceDir, vaultRoot, provider });
    // Only real.md should have been ingested.
    expect(result.ingested).toBe(1);
  });
});
