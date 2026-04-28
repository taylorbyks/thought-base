import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { patchGraphifyHtml } from "./graph-patch.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-graph-patch-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const sampleGraphify = `
<html><body>
<script>
const nodesDS = new vis.DataSet([{ id: 1 }]);
const edgesDS = new vis.DataSet([]);
const container = document.getElementById('graph');
const network = new vis.Network(container, { nodes: nodesDS, edges: edgesDS }, {
  physics: { stabilization: { fit: true } }
});
</script>
</body></html>
`;

describe("patchGraphifyHtml", () => {
  it("returns not-found when the file is missing", async () => {
    const r = await patchGraphifyHtml(join(dir, "nope.html"));
    expect(r).toEqual({ patched: false, reason: "not-found" });
  });

  it("rewrites `const network = new vis.Network(` to expose it on window", async () => {
    const path = join(dir, "graph.html");
    await writeFile(path, sampleGraphify);
    const r = await patchGraphifyHtml(path);
    expect(r).toEqual({ patched: true, reason: "patched" });
    const content = await readFile(path, "utf8");
    expect(content).toContain("window.__tbNetwork = new vis.Network(");
    expect(content).toContain("window.__tbNodesDS = new vis.DataSet(");
    expect(content).toContain("window.__tbEdgesDS = new vis.DataSet(");
  });

  it("injects an auto-fit script before </body> so the graph refits on iframe resize", async () => {
    const path = join(dir, "graph.html");
    await writeFile(path, sampleGraphify);
    await patchGraphifyHtml(path);
    const content = await readFile(path, "utf8");
    expect(content).toContain("__tb-autofit__");
    expect(content).toContain("ResizeObserver");
    // Script lands BEFORE </body>, not after, so it executes in the right order.
    const idxScript = content.indexOf("__tb-autofit__");
    const idxBody = content.indexOf("</body>");
    expect(idxScript).toBeLessThan(idxBody);
  });

  it("is idempotent — second run reports already-patched without rewriting", async () => {
    const path = join(dir, "graph.html");
    await writeFile(path, sampleGraphify);
    await patchGraphifyHtml(path);
    const r = await patchGraphifyHtml(path);
    expect(r).toEqual({ patched: false, reason: "already-patched" });
  });

  it("returns no-match (without throwing) when graphify changes its declaration", async () => {
    const path = join(dir, "graph.html");
    await writeFile(path, "<html><body><script>let net = new SomethingElse();</script></body></html>");
    const r = await patchGraphifyHtml(path);
    expect(r).toEqual({ patched: false, reason: "no-match" });
  });
});
