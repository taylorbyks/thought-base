import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { existsSync } from "node:fs";
import type { LLMProvider } from "../llm/provider.js";
import type { TagStore } from "../state/tag-store.js";
import type { EntityStore } from "../entities/types.js";

export interface TopicAuthorOptions {
  provider: LLMProvider;
  tagStore: TagStore;
  entityStore: EntityStore;
  /** Absolute path to `<vault>/wiki`. */
  wikiDir: string;
  /** Minimum number of concept-with-page entities required to fire a topic. */
  minConcepts?: number;
  onProgress?: (evt: TopicEvent) => void;
}

export type TopicEvent =
  | { kind: "topic"; tag: string; path: string }
  | { kind: "topic-skipped"; tag: string; reason: string }
  | { kind: "topic-failed"; tag: string; error: string };

export interface TopicAuthorResult {
  topicsAuthored: number;
  tagsConsidered: number;
}

/**
 * Post-ingest pass: for every tag with ≥N entities that already have concept
 * pages on disk, ask the provider to author a topic page cross-linking them,
 * and write it to `wiki/topics/<slug>.md`.
 *
 * Cheap: only tags crossing the threshold hit the LLM. Re-run is idempotent —
 * an existing topic page is read as `existingMarkdown` so the LLM merges.
 */
export class TopicAuthoringPass {
  async run(opts: TopicAuthorOptions): Promise<TopicAuthorResult> {
    const minConcepts = opts.minConcepts ?? 2;
    const topicsDir = join(opts.wikiDir, "topics");
    await mkdir(topicsDir, { recursive: true });

    const candidates = opts.tagStore.tagsAtLeast(minConcepts);
    let authored = 0;

    for (const { tag, entityIds } of candidates) {
      const concepts: { name: string; relativePath: string }[] = [];
      for (const id of entityIds) {
        const e = await opts.entityStore.getById(id);
        if (!e) continue;
        const conceptSlug = slugify(e.name);
        const conceptPath = join(opts.wikiDir, "concepts", `${conceptSlug}.md`);
        if (!existsSync(conceptPath)) continue;
        concepts.push({
          name: e.name,
          relativePath: relative(topicsDir, conceptPath),
        });
      }
      if (concepts.length < minConcepts) {
        opts.onProgress?.({
          kind: "topic-skipped",
          tag,
          reason: `only ${concepts.length} concept page(s) exist`,
        });
        continue;
      }

      const topicSlug = slugify(tag);
      const topicPath = join(topicsDir, `${topicSlug}.md`);
      let existingMarkdown: string | undefined;
      try {
        existingMarkdown = stripFrontmatter(await readFile(topicPath, "utf8"));
      } catch {
        /* first time authoring this topic */
      }

      try {
        const body = await opts.provider.writeTopicPage({
          tag,
          title: humanize(tag),
          concepts,
          ...(existingMarkdown ? { existingMarkdown } : {}),
        });
        await writeFile(topicPath, renderTopic(tag, concepts, body), "utf8");
        authored++;
        opts.onProgress?.({ kind: "topic", tag, path: topicPath });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        opts.onProgress?.({ kind: "topic-failed", tag, error: msg });
      }
    }

    return { topicsAuthored: authored, tagsConsidered: candidates.length };
  }
}

function renderTopic(
  tag: string,
  concepts: { name: string; relativePath: string }[],
  body: string,
): string {
  const fm = [
    "---",
    `title: ${humanize(tag)}`,
    `tag: ${tag}`,
    `concepts: [${concepts.map((c) => `"${c.name.replace(/"/g, '\\"')}"`).join(", ")}]`,
    `last_updated: ${new Date().toISOString()}`,
    "---",
    "",
  ].join("\n");
  return fm + body.trim() + "\n";
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function humanize(tag: string): string {
  return tag
    .split("-")
    .filter(Boolean)
    .map((w) => {
      // Preserve all-caps acronyms; otherwise capitalize.
      if (w.length <= 3 && w === w.toLowerCase() && /^[a-z]+$/.test(w)) {
        return w[0]!.toUpperCase() + w.slice(1);
      }
      return w[0]!.toUpperCase() + w.slice(1);
    })
    .join(" ");
}

function stripFrontmatter(md: string): string {
  if (!md.startsWith("---")) return md;
  const end = md.indexOf("\n---", 3);
  if (end === -1) return md;
  return md.slice(end + 4).replace(/^\n+/, "");
}
