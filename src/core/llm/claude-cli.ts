import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sanitizeText } from "../parsing/sanitize.js";
import type {
  AnswerFile,
  Chunk,
  EntityExtractionResult,
  Insight,
  LLMProvider,
  MergeDecision,
  PageDraft,
  Summary,
  Tags,
  TopicDraft,
  VaultScope,
  VaultSnapshot,
} from "./provider.js";
import type { EntityType } from "../entities/canonicalize.js";

export interface ClaudeExec {
  (args: { prompt: string; cwd?: string; timeoutMs?: number }): Promise<string>;
}

/**
 * Default exec: spawns `claude -p <prompt>` and returns stdout.
 * `--permission-mode acceptEdits` lets the agent use its read/search tools
 * non-interactively. We still avoid asking it to write files — the daemon
 * handles persistence.
 */
export const defaultClaudeExec: ClaudeExec = async ({ prompt, cwd, timeoutMs }) => {
  // Node's spawn() rejects argv values containing NUL. We already sanitize at
  // the parser layer, but strip again here so future callers can't slip one in.
  const safe = sanitizeText(prompt);
  return new Promise((resolve, reject) => {
    const child = spawn(
      "claude",
      ["-p", safe, "--permission-mode", "acceptEdits"],
      {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: process.env,
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    const to = timeoutMs
      ? setTimeout(() => {
          child.kill("SIGTERM");
          reject(new Error(`claude -p timed out after ${timeoutMs}ms`));
        }, timeoutMs)
      : null;
    child.on("error", (err) => {
      if (to) clearTimeout(to);
      reject(err);
    });
    child.on("close", (code) => {
      if (to) clearTimeout(to);
      if (code !== 0) {
        reject(new Error(`claude -p exited ${code}: ${stderr.trim() || stdout.trim()}`));
      } else {
        resolve(stdout.trim());
      }
    });
  });
};

export interface ClaudeCliOptions {
  exec?: ClaudeExec;
  vaultRoot: string;
  defaultTimeoutMs?: number;
}

/**
 * POC Tier 2 provider per §4.4 — shells out to `claude -p` against the vault.
 * Used for wiki-page authoring, merge decisions, index.md maintenance, and the
 * Ask agent loop during initial development. Zero marginal cost (user's Claude
 * Max subscription).
 */
export class ClaudeCliProvider implements LLMProvider {
  public readonly name = "claude-cli";
  private readonly exec: ClaudeExec;
  private readonly vaultRoot: string;
  private readonly timeoutMs: number;

  constructor(opts: ClaudeCliOptions) {
    this.exec = opts.exec ?? defaultClaudeExec;
    this.vaultRoot = opts.vaultRoot;
    // Long-form page authoring on dense source material (legal briefs,
    // research papers) regularly takes >120s. 300s is a safer default;
    // override via TB_CLAUDE_TIMEOUT_MS for very long agent loops.
    this.timeoutMs =
      opts.defaultTimeoutMs ??
      (process.env.TB_CLAUDE_TIMEOUT_MS ? Number(process.env.TB_CLAUDE_TIMEOUT_MS) : 300_000);
  }

  async extractEntities(chunk: Chunk): Promise<EntityExtractionResult> {
    // Post-split Claude is the only LLM, so this lives here instead of GLM.
    // One call per file (or per chunk when we fall back for oversized inputs).
    const prompt = [
      `Extract structured knowledge from the following text chunk for a personal wiki.`,
      `Return STRICTLY a single JSON object matching this TypeScript type:`,
      ``,
      `{`,
      `  "entities": Array<{`,
      `    "name": string,                  // canonical display form, e.g. "Karl Popper" not "popper"`,
      `    "type": "person" | "concept" | "technology" | "project" | "organization" | "work",`,
      `    "contextSnippet": string,        // <= 200 chars from the input that justifies the entity`,
      `    "isPrimarySubject": boolean      // true if this entity is what the text is PRIMARILY about`,
      `  }>,`,
      `  "summary": string,                 // 1-3 sentences describing the content`,
      `  "tags": string[]                   // 1-6 short lowercase tags, e.g. "philosophy-of-science"`,
      `}`,
      ``,
      `Rules:`,
      `- Extract ONLY entities that are NAMED or explicitly referenced as concepts.`,
      `- Do NOT invent entities. Do NOT speculate beyond the text.`,
      `- At most one entity should have isPrimarySubject=true. If the text is about something general, none may be primary.`,
      `- Output ONLY the JSON object, no prose, no markdown fences.`,
      ``,
      `TEXT:`,
      chunk.text,
    ].join("\n");
    const raw = await this.exec({ prompt, cwd: this.vaultRoot, timeoutMs: this.timeoutMs });
    const unfenced = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    return JSON.parse(unfenced) as EntityExtractionResult;
  }

  async summarizeChunk(chunk: Chunk): Promise<Summary> {
    const prompt = `Summarize the following text in 1-3 sentences. Output only the summary.\n\n${chunk.text}`;
    const text = (await this.exec({ prompt, cwd: this.vaultRoot, timeoutMs: this.timeoutMs })).trim();
    return { text };
  }

  async classifyTags(chunk: Chunk): Promise<Tags> {
    const prompt = `Return JSON {"tags": string[]} — 1 to 6 short lowercase tags for the following text. No prose.\n\n${chunk.text}`;
    const raw = await this.exec({ prompt, cwd: this.vaultRoot, timeoutMs: this.timeoutMs });
    const unfenced = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    return JSON.parse(unfenced) as Tags;
  }

  async writeWikiPage(draft: PageDraft): Promise<string> {
    const existing = draft.existingMarkdown
      ? `\n\n## Existing page body (merge with new content, preserve facts):\n${draft.existingMarkdown}\n`
      : "";
    const sourceContext = draft.sourceChunks
      .map(
        (c, i) =>
          `### Source chunk ${i + 1} (ordinal ${c.ordinal})\n${
            c.headings && c.headings.length ? `Headings: ${c.headings.join(" > ")}\n\n` : ""
          }${c.text}`,
      )
      .join("\n\n");
    const prompt = [
      `You are writing a wiki page for "${draft.title}" in a personal knowledge base.`,
      `Source folders: ${draft.sourceFolders.join(", ") || "(none)"}`,
      `Source files: ${draft.sourceFiles.join(", ") || "(none)"}`,
      `Related entities: ${draft.relatedEntityNames.join(", ") || "(none)"}`,
      `Output ONLY markdown — no prose preamble, no code fences. Start with a level-1 heading.`,
      `Use [[Entity Name]] for cross-links to related entities. Cite source files inline where relevant.`,
      existing,
      `## New source material:`,
      sourceContext,
    ].join("\n\n");
    return this.exec({ prompt, cwd: this.vaultRoot, timeoutMs: this.timeoutMs });
  }

  async writeTopicPage(draft: TopicDraft): Promise<string> {
    const existing = draft.existingMarkdown
      ? `\n\n## Existing page body (merge with any new content, preserve facts):\n${draft.existingMarkdown}\n`
      : "";
    const conceptList = draft.concepts
      .map((c) => {
        const s = c.summary ? ` — ${c.summary}` : "";
        return `- [[${c.name}]] (${c.relativePath})${s}`;
      })
      .join("\n");
    const prompt = [
      `You are writing a TOPIC page for a personal wiki. A topic is a thematic umbrella that groups related concepts.`,
      `Topic tag: "${draft.tag}"`,
      `Topic title: "${draft.title}"`,
      ``,
      `These concepts share the tag "${draft.tag}" — the topic page should synthesize what unites them:`,
      conceptList,
      existing,
      ``,
      `Output ONLY markdown — no preamble, no code fences. Start with a level-1 heading "# ${draft.title}".`,
      `Aim for 150–300 words: a brief overview of the theme, then a "## Concepts" section with [[Concept Name]](relative/path.md) bullets linking the concepts above.`,
      `Use the exact relative paths given for links. Do not invent concepts that aren't in the list.`,
    ].join("\n");
    return this.exec({ prompt, cwd: this.vaultRoot, timeoutMs: this.timeoutMs });
  }

  async decideMerge(
    candidate: { name: string; type: EntityType; contextSnippet: string },
    existing: { id: string; name: string; type: EntityType; contextSnippet?: string }[],
  ): Promise<MergeDecision> {
    const prompt = [
      `Determine whether the candidate entity refers to the same real-world thing as one of the existing entities.`,
      ``,
      `Candidate: ${candidate.name} (type: ${candidate.type})`,
      `Context: "${candidate.contextSnippet}"`,
      ``,
      `Existing entities:`,
      ...existing.map(
        (e, i) =>
          `${i + 1}. id=${e.id} name="${e.name}" type=${e.type}${e.contextSnippet ? ` context="${e.contextSnippet}"` : ""}`,
      ),
      ``,
      `Return ONLY a JSON object with keys: same (boolean), chosenId (string, the matching entity id if same=true), confidence (0-1), reasoning (<=150 chars).`,
      `Example: {"same": true, "chosenId": "e_abc", "confidence": 0.92, "reasoning": "Same author, different work."}`,
    ].join("\n");
    const raw = await this.exec({ prompt, cwd: this.vaultRoot, timeoutMs: this.timeoutMs });
    return parseJsonDecision(raw);
  }

  async answerQuestion(question: string, scope: VaultScope): Promise<AnswerFile> {
    // POC: `claude -p` reads the vault and returns a markdown answer. The
    // daemon writes the file itself so we don't depend on the CLI's write
    // permissions in non-interactive mode.
    const scopeLine =
      scope.kind === "folder"
        ? `Only consider pages whose frontmatter source_folders contains the folder with id "${scope.folderId}".`
        : `Consider all sources in the vault.`;
    const date = new Date().toISOString().slice(0, 10);
    const slug = toSlug(question).slice(0, 60);
    const filename = `${date}-${slug}.md`;
    const prompt = [
      `You are the Ask agent for a personal knowledge base. The current working directory is the vault root.`,
      `Vault layout: wiki/index.md (top-level TOC), wiki/concepts/*.md (one page per entity).`,
      scopeLine,
      ``,
      `Question: ${question}`,
      ``,
      `Read wiki/index.md first, then navigate to the most relevant concept pages.`,
      `Return ONLY the final answer as markdown — no code fences, no preamble like "Here is the answer:". Start with a level-2 heading.`,
      `Do NOT write files. Do NOT ask questions. If the vault is empty or nothing relevant is found, say so in one short paragraph.`,
    ].join("\n");

    let markdown: string;
    try {
      markdown = await this.exec({
        prompt,
        cwd: this.vaultRoot,
        timeoutMs: this.timeoutMs,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Ask failed (claude -p): ${msg}`);
    }

    const savedPath = join(this.vaultRoot, "generated", "qa", filename);
    const frontmatter = [
      "---",
      `question: ${JSON.stringify(question)}`,
      `date: ${new Date().toISOString()}`,
      `scope: ${scope.kind}${scope.kind === "folder" ? ` (${scope.folderId})` : ""}`,
      `generated_by: thoughtbase`,
      "---",
      "",
    ].join("\n");
    await mkdir(join(this.vaultRoot, "generated", "qa"), { recursive: true });
    await writeFile(savedPath, frontmatter + markdown.trim() + "\n", "utf8");

    return {
      filename,
      savedPath,
      markdown,
      costUsd: 0, // POC uses Claude Max subscription — no marginal API cost.
      partial: false,
    };
  }

  async updateIndex(directory: string): Promise<string> {
    const prompt = [
      `Rewrite the index.md for the directory ${directory} to reflect its current contents.`,
      `Use a concise bulleted list: each bullet is [Title](relative-path) — one-line description.`,
      `Sort concept pages alphabetically. Place subdirectory indexes at the top as "## Subfolders".`,
      `Output ONLY the new markdown body, no code fences.`,
    ].join("\n");
    return this.exec({ prompt, cwd: this.vaultRoot, timeoutMs: this.timeoutMs });
  }

  async deepInsight(_snapshot: VaultSnapshot): Promise<Insight[]> {
    throw new Error("ClaudeCliProvider.deepInsight: route to Tier 3 (Opus)");
  }
}

function parseJsonDecision(raw: string): MergeDecision {
  const trimmed = raw.trim();
  // Claude may wrap in code fences; strip.
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const obj = JSON.parse(unfenced) as Partial<MergeDecision>;
  if (typeof obj.same !== "boolean" || typeof obj.confidence !== "number") {
    throw new Error(`ClaudeCliProvider: malformed decideMerge response: ${raw.slice(0, 200)}`);
  }
  return {
    same: obj.same,
    confidence: obj.confidence,
    reasoning: obj.reasoning ?? "",
    ...(obj.chosenId ? { chosenId: obj.chosenId } : {}),
  };
}

function toSlug(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}
