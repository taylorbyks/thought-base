import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";

/**
 * Graphify writes its vis.js network into a script-scoped `const network`
 * which the embedding `browse.html` can't reach. Re-fitting the graph after
 * iframe resize requires `network.fit()`, so we patch graph.html once to
 * expose the instance on `window`. The patch is idempotent — re-runs detect
 * the existing assignment and no-op.
 *
 * Also exposes `nodesDS` / `edgesDS` so future enhancements (filtering by
 * tag, jumping to a node) can reach the underlying DataSet.
 *
 * Failure is non-fatal — graceful degradation means: graph still renders
 * (it just won't auto-refit on iframe resize). We never throw.
 */

export interface GraphPatchResult {
  patched: boolean;
  reason: "patched" | "already-patched" | "not-found" | "no-match";
}

const NETWORK_RE = /const network = new vis\.Network\(/;
const NETWORK_REPLACEMENT = "const network = window.__tbNetwork = new vis.Network(";
const NODES_RE = /const nodesDS = new vis\.DataSet\(/;
const NODES_REPLACEMENT = "const nodesDS = window.__tbNodesDS = new vis.DataSet(";
const EDGES_RE = /const edgesDS = new vis\.DataSet\(/;
const EDGES_REPLACEMENT = "const edgesDS = window.__tbEdgesDS = new vis.DataSet(";

const ALREADY_MARKER = "window.__tbNetwork = ";
const AUTOFIT_MARKER = "// __tb-autofit__";

/**
 * Self-contained auto-fit script appended to graph.html. It runs INSIDE the
 * iframe (so cross-origin file:// barriers don't matter) and calls
 * network.fit() whenever the body resizes. This handles two real cases:
 *   1. Iframe loads at small size, vis.js fits to that, then iframe grows —
 *      we fit again at the new size.
 *   2. User resizes the browser window or toggles the right pane — same.
 *
 * Wrapped in try/catch and an inner-script tag so a future graphify update
 * that doesn't define `network` won't break this whole block.
 */
const AUTOFIT_SCRIPT = `
<script>
${AUTOFIT_MARKER}
(function () {
  function tryFit() {
    try {
      var n = window.__tbNetwork;
      if (n && typeof n.fit === "function") {
        n.fit({ animation: { duration: 250, easingFunction: "easeInOutQuad" } });
      }
    } catch (_) { /* ignore */ }
  }
  // Initial deferred fit: lets vis.js finish stabilization at the now-correct size.
  if (document.readyState === "complete") setTimeout(tryFit, 100);
  else window.addEventListener("load", function () { setTimeout(tryFit, 100); });
  // Continuous: refit when the iframe body actually changes size.
  if (typeof ResizeObserver === "function") {
    var pending = null;
    var ro = new ResizeObserver(function () {
      if (pending) cancelAnimationFrame(pending);
      pending = requestAnimationFrame(function () { pending = null; tryFit(); });
    });
    ro.observe(document.body);
  }
  window.addEventListener("resize", function () { setTimeout(tryFit, 50); });
})();
</script>
`;

export async function patchGraphifyHtml(graphHtmlPath: string): Promise<GraphPatchResult> {
  if (!existsSync(graphHtmlPath)) {
    return { patched: false, reason: "not-found" };
  }
  const original = await readFile(graphHtmlPath, "utf8");
  if (original.includes(ALREADY_MARKER)) {
    return { patched: false, reason: "already-patched" };
  }
  if (!NETWORK_RE.test(original)) {
    return { patched: false, reason: "no-match" };
  }
  let patched = original
    .replace(NETWORK_RE, NETWORK_REPLACEMENT)
    .replace(NODES_RE, NODES_REPLACEMENT)
    .replace(EDGES_RE, EDGES_REPLACEMENT);
  // Inject the in-iframe auto-fit script before </body> so it runs after
  // graphify's own scripts have created `network`.
  if (!patched.includes(AUTOFIT_MARKER)) {
    if (patched.includes("</body>")) {
      patched = patched.replace("</body>", `${AUTOFIT_SCRIPT}\n</body>`);
    } else {
      patched = patched + AUTOFIT_SCRIPT;
    }
  }
  await writeFile(graphHtmlPath, patched, "utf8");
  return { patched: true, reason: "patched" };
}
