import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LLMProvider, Chunk } from "../llm/provider.js";
import type { EntityType } from "../entities/canonicalize.js";

export interface WikiPageWriterOptions {
  router: LLMProvider;
  vaultRoot: string;
}

export interface AuthorPageInput {
  title: string;
  entityType: EntityType;
  sourceChunks: Chunk[];
  relatedEntityNames: string[];
  sourceFolders: string[];
  sourceFiles: string[];
  mentionsCount: number;
}

export interface AuthorPageResult {
  path: string;
  bytes: number;
}

/**
 * Tier 2 wiki page authoring per §5.2 step 7.
 * Reads the existing page (if any), builds a PageDraft, and asks the router
 * (→ Tier 2 Sonnet) to rewrite with the new content merged. Output is written
 * under <vault>/wiki/concepts/<slug>.md with YAML frontmatter.
 */
export class WikiPageWriter {
  constructor(private readonly opts: WikiPageWriterOptions) {}

  async authorPage(input: AuthorPageInput): Promise<AuthorPageResult> {
    const slug = toSlug(input.title);
    const subdir = input.entityType === "person" || input.entityType === "concept" ? "concepts" : "concepts";
    const dir = join(this.opts.vaultRoot, "wiki", subdir);
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${slug}.md`);

    let existingMarkdown: string | undefined;
    try {
      existingMarkdown = stripFrontmatter(await readFile(path, "utf8"));
    } catch {
      /* first time — no existing page */
    }

    const body = await this.opts.router.writeWikiPage({
      title: input.title,
      sourceChunks: input.sourceChunks,
      relatedEntityNames: input.relatedEntityNames,
      sourceFolders: input.sourceFolders,
      sourceFiles: input.sourceFiles,
      ...(existingMarkdown ? { existingMarkdown } : {}),
    });

    const markdown = renderPage({
      title: input.title,
      sourceFolders: input.sourceFolders,
      sourceFiles: input.sourceFiles,
      mentionsCount: input.mentionsCount,
      body,
    });

    await writeFile(path, markdown, "utf8");
    return { path, bytes: markdown.length };
  }
}

function toSlug(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function yamlList(items: string[]): string {
  if (items.length === 0) return "[]";
  return "[" + items.map((i) => `"${i.replace(/"/g, '\\"')}"`).join(", ") + "]";
}

function renderPage(input: {
  title: string;
  sourceFolders: string[];
  sourceFiles: string[];
  mentionsCount: number;
  body: string;
}): string {
  const body = input.body.trim();
  const frontmatter = [
    "---",
    `title: ${input.title}`,
    `source_folders: ${yamlList(input.sourceFolders)}`,
    `source_files: ${yamlList(input.sourceFiles)}`,
    `mentions_count: ${input.mentionsCount}`,
    `last_updated: ${new Date().toISOString()}`,
    "---",
    "",
  ].join("\n");
  return `${frontmatter}${body}\n`;
}

function stripFrontmatter(md: string): string {
  if (!md.startsWith("---")) return md;
  const end = md.indexOf("\n---", 3);
  if (end === -1) return md;
  return md.slice(end + 4).replace(/^\n+/, "");
}
