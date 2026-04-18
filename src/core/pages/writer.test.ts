import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WikiPageWriter } from "./writer.js";
import type { LLMProvider } from "../llm/provider.js";

let vaultRoot: string;
beforeEach(async () => {
  vaultRoot = await mkdtemp(join(tmpdir(), "tb-page-"));
});
afterEach(async () => {
  await rm(vaultRoot, { recursive: true, force: true });
});

function stubRouter(body: string): LLMProvider {
  return {
    name: "stub",
    extractEntities: vi.fn(),
    summarizeChunk: vi.fn(),
    classifyTags: vi.fn(),
    writeWikiPage: vi.fn(async () => body),
    writeTopicPage: vi.fn(),
    decideMerge: vi.fn(),
    answerQuestion: vi.fn(),
    updateIndex: vi.fn(),
    deepInsight: vi.fn(),
  } as unknown as LLMProvider;
}

describe("WikiPageWriter", () => {
  it("writes a new page under vault/wiki/concepts with frontmatter and LLM body", async () => {
    const body = "# Karl Popper\n\nAustrian-British philosopher of science.";
    const router = stubRouter(body);
    const writer = new WikiPageWriter({ router, vaultRoot });

    const result = await writer.authorPage({
      title: "Karl Popper",
      entityType: "person",
      sourceChunks: [
        { id: "c1", sourceFileId: "f1", ordinal: 1, text: "Popper wrote..." },
      ],
      relatedEntityNames: ["Falsifiability"],
      sourceFolders: ["/Books"],
      sourceFiles: ["popper.pdf"],
      mentionsCount: 5,
    });

    expect(result.path).toBe(join(vaultRoot, "wiki", "concepts", "karl-popper.md"));
    const contents = await readFile(result.path, "utf8");
    expect(contents).toMatch(/^---\n/);
    expect(contents).toMatch(/title: Karl Popper/);
    expect(contents).toMatch(/source_folders:/);
    expect(contents).toMatch(/mentions_count: 5/);
    expect(contents).toContain("Austrian-British philosopher of science.");
    expect(router.writeWikiPage).toHaveBeenCalledOnce();
  });

  it("reads existing page body and passes it as existingMarkdown to the LLM for merge", async () => {
    const existingDir = join(vaultRoot, "wiki", "concepts");
    await mkdir(existingDir, { recursive: true });
    const existingPath = join(existingDir, "karl-popper.md");
    await writeFile(
      existingPath,
      `---\ntitle: Karl Popper\nsource_folders: ["/Books"]\nmentions_count: 2\n---\n\nPrevious body here.`,
    );

    const router = stubRouter("# Karl Popper\n\nUpdated body.");
    const spy = router.writeWikiPage as ReturnType<typeof vi.fn>;
    const writer = new WikiPageWriter({ router, vaultRoot });

    await writer.authorPage({
      title: "Karl Popper",
      entityType: "person",
      sourceChunks: [{ id: "c1", sourceFileId: "f1", ordinal: 1, text: "new info" }],
      relatedEntityNames: [],
      sourceFolders: ["/Books", "/Research"],
      sourceFiles: ["popper.pdf", "lakatos.pdf"],
      mentionsCount: 6,
    });

    expect(spy).toHaveBeenCalledOnce();
    const draft = spy.mock.calls[0]![0];
    expect(draft.existingMarkdown).toContain("Previous body here.");
    expect(draft.title).toBe("Karl Popper");
    expect(draft.sourceFolders).toEqual(["/Books", "/Research"]);
  });
});
