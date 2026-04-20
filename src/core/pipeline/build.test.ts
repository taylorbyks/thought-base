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
