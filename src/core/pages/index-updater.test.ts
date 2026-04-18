import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IndexUpdater } from "./index-updater.js";
import type { LLMProvider } from "../llm/provider.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-index-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function stub(body: string): LLMProvider {
  return {
    name: "stub",
    extractEntities: vi.fn(),
    summarizeChunk: vi.fn(),
    classifyTags: vi.fn(),
    writeWikiPage: vi.fn(),
    writeTopicPage: vi.fn(),
    decideMerge: vi.fn(),
    answerQuestion: vi.fn(),
    updateIndex: vi.fn(async () => body),
    deepInsight: vi.fn(),
  } as unknown as LLMProvider;
}

describe("IndexUpdater", () => {
  it("flush() writes a queued directory's index.md with the router's output", async () => {
    const concepts = join(dir, "wiki", "concepts");
    await mkdir(concepts, { recursive: true });

    const router = stub("- [Popper](popper.md)\n- [Falsifiability](falsifiability.md)\n");
    const updater = new IndexUpdater({ router, debounceMs: 0 });
    updater.enqueue(concepts);
    await updater.flush();

    const text = await readFile(join(concepts, "index.md"), "utf8");
    expect(text).toContain("[Popper](popper.md)");
    expect(router.updateIndex).toHaveBeenCalledWith(concepts);
  });

  it("coalesces multiple enqueues of the same directory into one flush write", async () => {
    const concepts = join(dir, "wiki", "concepts");
    await mkdir(concepts, { recursive: true });

    const router = stub("body");
    const updater = new IndexUpdater({ router, debounceMs: 0 });
    updater.enqueue(concepts);
    updater.enqueue(concepts);
    updater.enqueue(concepts);
    await updater.flush();

    expect(router.updateIndex).toHaveBeenCalledTimes(1);
  });
});
