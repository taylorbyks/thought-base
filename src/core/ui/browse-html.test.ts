import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderBrowseHtml } from "./browse-html.js";

let wikiDir: string;
let cleanup: string[] = [];

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "tb-browse-"));
  wikiDir = join(root, "wiki");
  cleanup.push(root);
  await mkdir(join(wikiDir, "concepts"), { recursive: true });
  await mkdir(join(wikiDir, "topics"), { recursive: true });
});
afterEach(async () => {
  for (const r of cleanup) await rm(r, { recursive: true, force: true });
  cleanup = [];
});

describe("renderBrowseHtml", () => {
  it("rejects when wiki dir does not exist", async () => {
    await expect(renderBrowseHtml({ wikiDir: "/nope/never" })).rejects.toThrow(/wiki dir/i);
  });

  it("inlines a parseable JSON blob with each concept and topic page", async () => {
    await writeFile(
      join(wikiDir, "concepts", "karl-popper.md"),
      "---\ntitle: Karl Popper\nmentions_count: 5\n---\n\n# Karl Popper\n\nPhilosopher.",
    );
    await writeFile(
      join(wikiDir, "concepts", "falsifiability.md"),
      "---\ntitle: Falsifiability\n---\n\n# Falsifiability\n\nDemarcation criterion.",
    );
    await writeFile(
      join(wikiDir, "topics", "philosophy-of-science.md"),
      "---\ntitle: Philosophy of Science\ntag: philosophy-of-science\nconcepts: [\"Karl Popper\", \"Falsifiability\"]\n---\n\n# Philosophy of Science\n\nSynthesis.",
    );

    const html = await renderBrowseHtml({ wikiDir });
    // The data blob is inlined as <script id="tb-data" type="application/json">...</script>.
    const m = html.match(/<script id="tb-data"[^>]*>([\s\S]*?)<\/script>/);
    expect(m, "tb-data script tag must be present").toBeTruthy();
    const data = JSON.parse(m![1]!);
    expect(Array.isArray(data.pages)).toBe(true);

    const titles = data.pages.map((p: { title: string }) => p.title).sort();
    expect(titles).toEqual(
      ["Falsifiability", "Karl Popper", "Philosophy of Science"].sort(),
    );

    // Topic page surfaces its concepts array from frontmatter.
    const topic = data.pages.find((p: { kind: string }) => p.kind === "topic");
    expect(topic.frontmatter.concepts).toEqual(["Karl Popper", "Falsifiability"]);
  });

  it("renders graphPath as null when graphify-out is absent", async () => {
    await writeFile(join(wikiDir, "concepts", "x.md"), "# X\n");
    const html = await renderBrowseHtml({ wikiDir });
    const m = html.match(/<script id="tb-data"[^>]*>([\s\S]*?)<\/script>/);
    const data = JSON.parse(m![1]!);
    expect(data.graphPath).toBeNull();
  });

  it("renders graphPath as relative graphify-out/graph.html when present", async () => {
    await writeFile(join(wikiDir, "concepts", "x.md"), "# X\n");
    await mkdir(join(wikiDir, "graphify-out"), { recursive: true });
    await writeFile(join(wikiDir, "graphify-out", "graph.html"), "<html></html>");
    const html = await renderBrowseHtml({ wikiDir });
    const m = html.match(/<script id="tb-data"[^>]*>([\s\S]*?)<\/script>/);
    const data = JSON.parse(m![1]!);
    expect(data.graphPath).toBe("graphify-out/graph.html");
  });

  it("does NOT walk into graphify-out (no leaked README pages)", async () => {
    await writeFile(join(wikiDir, "concepts", "x.md"), "# X\n");
    await mkdir(join(wikiDir, "graphify-out"), { recursive: true });
    await writeFile(join(wikiDir, "graphify-out", "GRAPH_REPORT.md"), "# Report\n");
    const html = await renderBrowseHtml({ wikiDir });
    const m = html.match(/<script id="tb-data"[^>]*>([\s\S]*?)<\/script>/);
    const data = JSON.parse(m![1]!);
    const titles = data.pages.map((p: { title: string }) => p.title);
    expect(titles).not.toContain("Report");
  });

  it("inlines marked UMD so the page renders markdown without network", async () => {
    await writeFile(join(wikiDir, "concepts", "x.md"), "# X\n\n**bold**");
    const html = await renderBrowseHtml({ wikiDir });
    // The marked UMD declares this signature line near the top of its bundle.
    expect(html).toContain("marked");
    expect(html).toMatch(/typeof exports/); // UMD wrapper signature
  });
});
