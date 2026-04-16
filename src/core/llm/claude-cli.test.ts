import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCliProvider, type ClaudeExec } from "./claude-cli.js";

describe("ClaudeCliProvider", () => {
  it("writeWikiPage passes title, sources, and related entities into the prompt", async () => {
    const exec = vi.fn<ClaudeExec>(async () => "# Karl Popper\n\nBody content.");
    const provider = new ClaudeCliProvider({ exec, vaultRoot: "/vault" });

    const out = await provider.writeWikiPage({
      title: "Karl Popper",
      sourceChunks: [
        { id: "c1", sourceFileId: "f1", ordinal: 1, text: "Popper introduced falsifiability.", headings: [] },
      ],
      relatedEntityNames: ["Falsifiability"],
      sourceFolders: ["/Books"],
      sourceFiles: ["popper.pdf"],
    });

    expect(out).toContain("# Karl Popper");
    const call = exec.mock.calls[0]![0];
    expect(call.cwd).toBe("/vault");
    expect(call.prompt).toContain("Karl Popper");
    expect(call.prompt).toContain("Falsifiability");
    expect(call.prompt).toContain("popper.pdf");
    expect(call.prompt).toContain("Popper introduced falsifiability.");
  });

  it("decideMerge parses JSON response into a MergeDecision", async () => {
    const exec = vi.fn<ClaudeExec>(async () =>
      '{"same": true, "chosenId": "e_abc", "confidence": 0.92, "reasoning": "Same author referred to informally"}',
    );
    const provider = new ClaudeCliProvider({ exec, vaultRoot: "/vault" });

    const decision = await provider.decideMerge(
      { name: "K. Popper", type: "person", contextSnippet: "K. Popper wrote..." },
      [{ id: "e_abc", name: "Karl Popper", type: "person", contextSnippet: "Karl Popper" }],
    );

    expect(decision).toEqual({
      same: true,
      chosenId: "e_abc",
      confidence: 0.92,
      reasoning: "Same author referred to informally",
    });
  });

  it("decideMerge tolerates code-fenced JSON responses", async () => {
    const exec = vi.fn<ClaudeExec>(async () =>
      '```json\n{"same": false, "confidence": 0.8, "reasoning": "Different people"}\n```',
    );
    const provider = new ClaudeCliProvider({ exec, vaultRoot: "/vault" });

    const decision = await provider.decideMerge(
      { name: "Friedrich Popper", type: "person", contextSnippet: "" },
      [{ id: "e1", name: "Karl Popper", type: "person" }],
    );

    expect(decision.same).toBe(false);
    expect(decision.confidence).toBe(0.8);
  });

  it("extractEntities parses JSON output from claude -p and strips code fences if present", async () => {
    const fenced =
      '```json\n{"entities":[{"name":"Karl Popper","type":"person","contextSnippet":"...","isPrimarySubject":true}],"summary":"About Popper.","tags":["philosophy"]}\n```';
    const exec = vi.fn<ClaudeExec>(async () => fenced);
    const provider = new ClaudeCliProvider({ exec, vaultRoot: "/v" });
    const result = await provider.extractEntities({
      id: "c",
      sourceFileId: "f",
      ordinal: 1,
      text: "Karl Popper argued falsifiability is the demarcation criterion.",
    });
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]!.name).toBe("Karl Popper");
    expect(result.summary).toContain("Popper");
    expect(result.tags).toContain("philosophy");
    const promptSent = exec.mock.calls[0]![0].prompt;
    expect(promptSent).toContain("Karl Popper argued falsifiability");
    expect(promptSent).toMatch(/isPrimarySubject/);
  });
});

describe("ClaudeCliProvider.answerQuestion", () => {
  let vaultRoot: string;
  beforeEach(async () => {
    vaultRoot = await mkdtemp(join(tmpdir(), "tb-ask-"));
    await mkdir(join(vaultRoot, "generated", "qa"), { recursive: true });
  });
  afterEach(async () => {
    await rm(vaultRoot, { recursive: true, force: true });
  });

  it("writes the LLM's markdown to generated/qa/<date>-<slug>.md with frontmatter", async () => {
    const markdownBody = "## Answer\n\nPopper rejected inductivism in favour of conjecture and refutation.";
    const exec = vi.fn<ClaudeExec>(async () => markdownBody);
    const provider = new ClaudeCliProvider({ exec, vaultRoot });

    const result = await provider.answerQuestion(
      "What did Popper think about inductivism?",
      { kind: "all" },
    );

    expect(result.filename).toMatch(/^\d{4}-\d{2}-\d{2}-what-did-popper/);
    const savedPath = (result as unknown as { savedPath: string }).savedPath;
    expect(savedPath.startsWith(vaultRoot)).toBe(true);
    expect(savedPath).toContain("generated/qa/");

    const contents = await readFile(savedPath, "utf8");
    expect(contents).toMatch(/^---\n/);
    expect(contents).toMatch(/question: "What did Popper/);
    expect(contents).toMatch(/scope: all/);
    expect(contents).toMatch(/generated_by: thoughtbase/);
    expect(contents).toContain("## Answer");
    expect(contents).toContain("conjecture and refutation");

    // Verified that we passed cwd = vaultRoot to the CLI.
    expect(exec.mock.calls[0]![0].cwd).toBe(vaultRoot);
    // And that the prompt does NOT include the broken "vault/" prefix.
    expect(exec.mock.calls[0]![0].prompt).not.toMatch(/vault\/wiki\//);
    expect(exec.mock.calls[0]![0].prompt).toContain("wiki/index.md");
  });

  it("wraps underlying CLI errors with a descriptive Ask-failed message", async () => {
    const exec = vi.fn<ClaudeExec>(async () => {
      throw new Error("claude -p exited 1: No authenticated session");
    });
    const provider = new ClaudeCliProvider({ exec, vaultRoot });
    await expect(provider.answerQuestion("x", { kind: "all" })).rejects.toThrow(
      /Ask failed.*No authenticated session/,
    );
  });
});
