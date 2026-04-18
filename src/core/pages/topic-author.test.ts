import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile, mkdir, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TopicAuthoringPass } from "./topic-author.js";
import { TagStore } from "../state/tag-store.js";
import { InMemoryEntityStore } from "../entities/in-memory-store.js";
import type { LLMProvider } from "../llm/provider.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-topic-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function stubProvider(body: string): LLMProvider {
  return {
    name: "stub",
    extractEntities: vi.fn(),
    summarizeChunk: vi.fn(),
    classifyTags: vi.fn(),
    writeWikiPage: vi.fn(),
    writeTopicPage: vi.fn(async () => body),
    decideMerge: vi.fn(),
    answerQuestion: vi.fn(),
    updateIndex: vi.fn(),
    deepInsight: vi.fn(),
  } as unknown as LLMProvider;
}

async function seedConceptPage(wikiDir: string, slug: string): Promise<void> {
  await mkdir(join(wikiDir, "concepts"), { recursive: true });
  await writeFile(
    join(wikiDir, "concepts", `${slug}.md`),
    `---\ntitle: ${slug}\n---\n\n# ${slug}\n\nConcept body.\n`,
  );
}

describe("TopicAuthoringPass", () => {
  it("authors a topic page for a tag shared by ≥2 concepts that exist on disk", async () => {
    const wikiDir = join(dir, "wiki");
    const tagStore = await TagStore.open(join(dir, "tags.json"));
    const entityStore = new InMemoryEntityStore();
    const p = await entityStore.upsert({ name: "Karl Popper", type: "person" });
    const f = await entityStore.upsert({ name: "Falsifiability", type: "concept" });
    tagStore.add("philosophy-of-science", p.id);
    tagStore.add("philosophy-of-science", f.id);

    await seedConceptPage(wikiDir, "karl-popper");
    await seedConceptPage(wikiDir, "falsifiability");

    const provider = stubProvider(
      "# Philosophy of Science\n\n## Concepts\n- [[Karl Popper]]\n- [[Falsifiability]]\n",
    );
    const pass = new TopicAuthoringPass();
    const result = await pass.run({ provider, tagStore, entityStore, wikiDir });

    expect(result.topicsAuthored).toBe(1);
    const out = join(wikiDir, "topics", "philosophy-of-science.md");
    await expect(access(out)).resolves.toBeUndefined();
    const body = await readFile(out, "utf8");
    expect(body).toMatch(/^---\n/);
    expect(body).toMatch(/tag: philosophy-of-science/);
    expect(body).toContain("Karl Popper");
    expect(body).toContain("## Concepts");
  });

  it("skips a tag whose entities have no concept pages yet", async () => {
    const wikiDir = join(dir, "wiki");
    const tagStore = await TagStore.open(join(dir, "tags.json"));
    const entityStore = new InMemoryEntityStore();
    const a = await entityStore.upsert({ name: "A", type: "concept" });
    const b = await entityStore.upsert({ name: "B", type: "concept" });
    tagStore.add("obscure-tag", a.id);
    tagStore.add("obscure-tag", b.id);
    // Concept pages absent on disk → skip.

    const provider = stubProvider("body");
    const pass = new TopicAuthoringPass();
    const result = await pass.run({ provider, tagStore, entityStore, wikiDir });
    expect(result.topicsAuthored).toBe(0);
    expect(provider.writeTopicPage).not.toHaveBeenCalled();
  });

  it("does not fire for tags below the threshold (default 2)", async () => {
    const wikiDir = join(dir, "wiki");
    const tagStore = await TagStore.open(join(dir, "tags.json"));
    const entityStore = new InMemoryEntityStore();
    const p = await entityStore.upsert({ name: "Solo", type: "concept" });
    tagStore.add("singleton", p.id);
    await seedConceptPage(wikiDir, "solo");

    const provider = stubProvider("body");
    const pass = new TopicAuthoringPass();
    const result = await pass.run({ provider, tagStore, entityStore, wikiDir });
    expect(result.topicsAuthored).toBe(0);
    expect(result.tagsConsidered).toBe(0);
  });

  it("merges with existing topic page body when one is on disk", async () => {
    const wikiDir = join(dir, "wiki");
    const tagStore = await TagStore.open(join(dir, "tags.json"));
    const entityStore = new InMemoryEntityStore();
    const a = await entityStore.upsert({ name: "A", type: "concept" });
    const b = await entityStore.upsert({ name: "B", type: "concept" });
    tagStore.add("shared", a.id);
    tagStore.add("shared", b.id);
    await seedConceptPage(wikiDir, "a");
    await seedConceptPage(wikiDir, "b");

    const topicPath = join(wikiDir, "topics", "shared.md");
    await mkdir(join(wikiDir, "topics"), { recursive: true });
    await writeFile(
      topicPath,
      "---\ntitle: Shared\n---\n\n# Shared\n\nprevious body to preserve.\n",
    );

    const provider = stubProvider("# Shared\n\nmerged body.");
    const pass = new TopicAuthoringPass();
    await pass.run({ provider, tagStore, entityStore, wikiDir });
    const draft = (provider.writeTopicPage as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(draft.existingMarkdown).toContain("previous body to preserve");
  });
});
