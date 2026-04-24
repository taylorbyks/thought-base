import OpenAI from "openai";
import { z } from "zod";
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

const EntityTypeSchema = z.enum([
  "person",
  "concept",
  "technology",
  "project",
  "organization",
  "work",
]);

const ExtractionSchema = z.object({
  entities: z.array(
    z.object({
      name: z.string().min(1),
      type: EntityTypeSchema,
      contextSnippet: z.string(),
      isPrimarySubject: z.boolean(),
    }),
  ),
  summary: z.string(),
  tags: z.array(z.string()),
});

const TagsSchema = z.object({ tags: z.array(z.string()) });

const EXTRACT_SYSTEM = `You extract structured knowledge from text chunks for a personal wiki.
Return STRICTLY a single JSON object matching this TypeScript type:

{
  "entities": Array<{
    "name": string,                  // canonical display form, e.g. "Karl Popper"
    "type": "person" | "concept" | "technology" | "project" | "organization" | "work",
    "contextSnippet": string,        // <= 200 chars from the input that justifies the entity
    "isPrimarySubject": boolean      // true if this entity is what the chunk is PRIMARILY about
  }>,
  "summary": string,                 // 1-3 sentences describing the chunk's content
  "tags": string[]                   // 1-6 short lowercase tags, e.g. "philosophy-of-science"
}

Rules:
- Extract ONLY entities that are NAMED or explicitly referenced as concepts.
- Do NOT invent entities. Do NOT speculate beyond the text.
- At most one entity may have isPrimarySubject=true.
- Output ONLY the JSON object. No prose. No markdown fences.`;

const REPAIR_SYSTEM = `Your previous response was not valid JSON. Return ONLY the JSON object described in the system prompt — no markdown fences, no prose, no trailing commentary.`;

/**
 * Thrown when GLM responds 429 with a quota / balance message. Quota errors
 * never recover within a single build — burning the rest of the file list on
 * identical failures is just slow noise. Callers (BuildRunner) catch this
 * specifically and abort the whole build with a friendly hint.
 */
export class GlmQuotaError extends Error {
  constructor(public readonly status: number, public readonly raw: string) {
    super(
      `GLM responded ${status} — your account has no credits or active resource pack for this model. ` +
        `Top up at https://bigmodel.cn (or your z.ai dashboard), OR unset GLM_API_KEY to fall back to Claude for tier-1 work. ` +
        `Original message: ${raw}`,
    );
    this.name = "GlmQuotaError";
  }
}

export interface GlmHttpClient {
  /**
   * Send a chat request to an OpenAI-compatible endpoint and return the raw
   * assistant text. Injectable for tests so we don't need a real HTTP server.
   */
  chatJson(input: {
    model: string;
    system: string;
    user: string;
    repairSystem?: string;
    temperature?: number;
  }): Promise<string>;
}

export interface GlmOptions {
  apiKey: string;
  baseURL: string;
  model: string;
  /** Override the HTTP client (tests). Defaults to OpenAI SDK. */
  client?: GlmHttpClient;
}

function openaiClient(apiKey: string, baseURL: string): GlmHttpClient {
  const openai = new OpenAI({ apiKey, baseURL });
  return {
    async chatJson({ model, system, user, temperature }) {
      const resp = await openai.chat.completions.create({
        model,
        temperature: temperature ?? 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      });
      return resp.choices[0]?.message?.content ?? "";
    },
  };
}

function stripFence(s: string): string {
  return s
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

/**
 * GLM / Zhipu Tier 1 provider. JSON-schema work only — entity extraction,
 * summarization, and tagging. Tier 2 methods throw with a routing-mistake
 * message so misconfigurations are loud, not silent.
 *
 * Ships with a one-shot JSON-repair retry: if the first response doesn't
 * parse, we re-ask the same prompt with a "your last output wasn't valid JSON"
 * system nudge. Two tries total.
 */
export class GlmProvider implements LLMProvider {
  public readonly name: string;
  private readonly client: GlmHttpClient;
  private readonly model: string;

  constructor(opts: GlmOptions) {
    this.client = opts.client ?? openaiClient(opts.apiKey, opts.baseURL);
    this.model = opts.model;
    this.name = `glm(${opts.model})`;
  }

  async extractEntities(chunk: Chunk): Promise<EntityExtractionResult> {
    return this.parseWithRetry(
      EXTRACT_SYSTEM,
      chunk.text,
      ExtractionSchema,
      "extractEntities",
    );
  }

  async summarizeChunk(chunk: Chunk): Promise<Summary> {
    const text = await this.client.chatJson({
      model: this.model,
      system:
        "Summarize the following text in 1-3 sentences. Return plain text, no JSON, no fences.",
      user: chunk.text,
      temperature: 0,
    });
    return { text: text.trim() };
  }

  async classifyTags(chunk: Chunk): Promise<Tags> {
    return this.parseWithRetry(
      'Return JSON {"tags": string[]} — 1 to 6 short lowercase tags for the following text. No prose, no markdown fences.',
      chunk.text,
      TagsSchema,
      "classifyTags",
    );
  }

  // ---- Tier 2 methods — GLM should never receive these. ----------------

  async writeWikiPage(_draft: PageDraft): Promise<string> {
    throw new Error("GlmProvider.writeWikiPage: route this call to a Tier 2 provider");
  }
  async writeTopicPage(_draft: TopicDraft): Promise<string> {
    throw new Error("GlmProvider.writeTopicPage: route this call to a Tier 2 provider");
  }
  async decideMerge(
    _candidate: { name: string; type: EntityType; contextSnippet: string },
    _existing: { id: string; name: string; type: EntityType }[],
  ): Promise<MergeDecision> {
    throw new Error("GlmProvider.decideMerge: route this call to a Tier 2 provider");
  }
  async answerQuestion(_q: string, _scope: VaultScope): Promise<AnswerFile> {
    throw new Error("GlmProvider.answerQuestion: route this call to a Tier 2 provider");
  }
  async updateIndex(_directory: string): Promise<string> {
    throw new Error("GlmProvider.updateIndex: route this call to a Tier 2 provider");
  }
  async deepInsight(_snapshot: VaultSnapshot): Promise<Insight[]> {
    throw new Error("GlmProvider.deepInsight: route this call to a Tier 3 (Opus) provider");
  }

  // -----------------------------------------------------------------------

  private async parseWithRetry<T>(
    system: string,
    user: string,
    schema: z.ZodType<T>,
    methodName: string,
  ): Promise<T> {
    let lastRaw = "";
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      let raw: string;
      try {
        raw = await this.client.chatJson({
          model: this.model,
          system: attempt === 0 ? system : `${system}\n\n${REPAIR_SYSTEM}`,
          user,
          temperature: 0,
        });
      } catch (httpErr) {
        // Surface quota errors immediately — retrying won't make credits appear.
        const msg = String(httpErr);
        const status = (httpErr as { status?: number }).status;
        const isQuota =
          status === 429 ||
          /\b429\b/.test(msg) ||
          /余额不足|无可用资源包|insufficient balance|no.*resource pack|quota/i.test(msg);
        if (isQuota) {
          throw new GlmQuotaError(status ?? 429, msg.slice(0, 200));
        }
        throw httpErr;
      }
      lastRaw = raw;
      try {
        const obj = JSON.parse(stripFence(raw));
        return schema.parse(obj);
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error(
      `GlmProvider.${methodName}: failed to parse JSON after retry. Last response: ${lastRaw.slice(0, 200)} — error: ${String(lastErr)}`,
    );
  }
}
