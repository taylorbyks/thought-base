import { describe, it, expect, vi } from "vitest";
import { GlmProvider, GlmQuotaError, type GlmHttpClient } from "./glm.js";

/** Minimal stub of the OpenAI-compatible shape GlmProvider uses. */
function stubClient(...responses: string[]): GlmHttpClient {
  let i = 0;
  return {
    chatJson: vi.fn(async () => {
      const r = responses[Math.min(i, responses.length - 1)]!;
      i++;
      return r;
    }),
  };
}

describe("GlmProvider.extractEntities", () => {
  it("parses a clean JSON response from the model", async () => {
    const raw = JSON.stringify({
      entities: [
        { name: "Karl Popper", type: "person", contextSnippet: "Popper wrote...", isPrimarySubject: true },
      ],
      summary: "About Popper.",
      tags: ["philosophy"],
    });
    const glm = new GlmProvider({
      apiKey: "x",
      baseURL: "http://x",
      model: "glm-4.6",
      client: stubClient(raw),
    });
    const result = await glm.extractEntities({
      id: "c",
      sourceFileId: "f",
      ordinal: 1,
      text: "Popper wrote falsifiability.",
    });
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]!.name).toBe("Karl Popper");
    expect(result.tags).toEqual(["philosophy"]);
  });

  it("strips ```json code fences before parsing", async () => {
    const raw =
      '```json\n{"entities":[],"summary":"x","tags":[]}\n```';
    const glm = new GlmProvider({
      apiKey: "x",
      baseURL: "http://x",
      model: "glm-4.6",
      client: stubClient(raw),
    });
    const result = await glm.extractEntities({
      id: "c",
      sourceFileId: "f",
      ordinal: 1,
      text: "hi",
    });
    expect(result.summary).toBe("x");
  });

  it("retries ONCE with a repair nudge when the first response isn't valid JSON", async () => {
    const bad = "here is your response: {entities: [this is not valid json}";
    const good = JSON.stringify({ entities: [], summary: "recovered", tags: [] });
    const client = stubClient(bad, good);
    const glm = new GlmProvider({
      apiKey: "x",
      baseURL: "http://x",
      model: "glm-4.6",
      client,
    });
    const result = await glm.extractEntities({
      id: "c",
      sourceFileId: "f",
      ordinal: 1,
      text: "t",
    });
    expect(result.summary).toBe("recovered");
    expect((client.chatJson as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2);
  });

  it("throws a descriptive error after the retry also fails", async () => {
    const client = stubClient("junk", "still junk");
    const glm = new GlmProvider({
      apiKey: "x",
      baseURL: "http://x",
      model: "glm-4.6",
      client,
    });
    await expect(
      glm.extractEntities({ id: "c", sourceFileId: "f", ordinal: 1, text: "t" }),
    ).rejects.toThrow(/GlmProvider.*parse/i);
  });

  it("throws GlmQuotaError immediately when the HTTP layer reports 429 (no retry)", async () => {
    const client: GlmHttpClient = {
      chatJson: vi.fn(async () => {
        const err = new Error("429 余额不足或无可用资源包,请充值。") as Error & { status?: number };
        err.status = 429;
        throw err;
      }),
    };
    const glm = new GlmProvider({
      apiKey: "x",
      baseURL: "http://x",
      model: "glm-4.7",
      client,
    });
    await expect(
      glm.extractEntities({ id: "c", sourceFileId: "f", ordinal: 1, text: "t" }),
    ).rejects.toBeInstanceOf(GlmQuotaError);
    // Critically: NO retry. Quota errors do not recover, so we don't waste another call.
    expect((client.chatJson as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it("detects quota errors even without an explicit status field (falls back to message regex)", async () => {
    const client: GlmHttpClient = {
      chatJson: vi.fn(async () => {
        // Some clients surface the raw upstream message without a `.status`.
        throw new Error("Request failed: 余额不足或无可用资源包,请充值。");
      }),
    };
    const glm = new GlmProvider({
      apiKey: "x",
      baseURL: "http://x",
      model: "glm-4.7",
      client,
    });
    await expect(
      glm.extractEntities({ id: "c", sourceFileId: "f", ordinal: 1, text: "t" }),
    ).rejects.toBeInstanceOf(GlmQuotaError);
  });

  it("throws on tier-2 methods with a routing-mistake message", async () => {
    const glm = new GlmProvider({
      apiKey: "x",
      baseURL: "http://x",
      model: "glm-4.6",
      client: stubClient("{}"),
    });
    await expect(
      glm.writeWikiPage({
        title: "x",
        sourceChunks: [],
        relatedEntityNames: [],
        sourceFolders: [],
        sourceFiles: [],
      }),
    ).rejects.toThrow(/tier 2/i);
  });
});
