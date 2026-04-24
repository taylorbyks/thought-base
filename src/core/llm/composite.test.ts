import { describe, it, expect, vi } from "vitest";
import { CompositeProvider } from "./composite.js";
import type { LLMProvider } from "./provider.js";

function mockProvider(name: string): LLMProvider {
  return {
    name,
    extractEntities: vi.fn(async () => ({ entities: [], summary: name, tags: [] })),
    summarizeChunk: vi.fn(async () => ({ text: name })),
    classifyTags: vi.fn(async () => ({ tags: [name] })),
    writeWikiPage: vi.fn(async () => `# ${name}`),
    writeTopicPage: vi.fn(async () => `# topic-${name}`),
    decideMerge: vi.fn(async () => ({ same: false, confidence: 0, reasoning: name })),
    answerQuestion: vi.fn(async () => ({
      filename: "",
      savedPath: "",
      markdown: name,
      costUsd: 0,
      partial: false,
    })),
    updateIndex: vi.fn(async () => name),
    deepInsight: vi.fn(async () => []),
  };
}

describe("CompositeProvider", () => {
  it("routes tier-1 methods (extract/summarize/classify) to the tier-1 provider", async () => {
    const tier1 = mockProvider("glm");
    const tier2 = mockProvider("claude");
    const provider = new CompositeProvider({ tier1, tier2 });
    const chunk = { id: "c", sourceFileId: "f", ordinal: 1, text: "hi" };

    await provider.extractEntities(chunk);
    await provider.summarizeChunk(chunk);
    await provider.classifyTags(chunk);

    expect(tier1.extractEntities).toHaveBeenCalledOnce();
    expect(tier1.summarizeChunk).toHaveBeenCalledOnce();
    expect(tier1.classifyTags).toHaveBeenCalledOnce();
    expect(tier2.extractEntities).not.toHaveBeenCalled();
  });

  it("routes authoring / agentic methods to tier 2", async () => {
    const tier1 = mockProvider("glm");
    const tier2 = mockProvider("claude");
    const provider = new CompositeProvider({ tier1, tier2 });

    await provider.writeWikiPage({
      title: "X",
      sourceChunks: [],
      relatedEntityNames: [],
      sourceFolders: [],
      sourceFiles: [],
    });
    await provider.writeTopicPage({ tag: "x", title: "X", concepts: [] });
    await provider.decideMerge(
      { name: "a", type: "person", contextSnippet: "" },
      [{ id: "b", name: "a", type: "person" }],
    );
    await provider.answerQuestion("q?", { kind: "all" });
    await provider.updateIndex("/dir");
    await provider.deepInsight({ pageCount: 0, entityCount: 0, recentlyChanged: [] });

    expect(tier2.writeWikiPage).toHaveBeenCalledOnce();
    expect(tier2.writeTopicPage).toHaveBeenCalledOnce();
    expect(tier2.decideMerge).toHaveBeenCalledOnce();
    expect(tier2.answerQuestion).toHaveBeenCalledOnce();
    expect(tier2.updateIndex).toHaveBeenCalledOnce();
    expect(tier2.deepInsight).toHaveBeenCalledOnce();
    expect(tier1.writeWikiPage).not.toHaveBeenCalled();
  });

  it("exposes a `name` that reflects its composition, for status/logging", () => {
    const provider = new CompositeProvider({
      tier1: mockProvider("glm-4.6"),
      tier2: mockProvider("claude-cli"),
    });
    expect(provider.name).toContain("glm-4.6");
    expect(provider.name).toContain("claude-cli");
  });
});
