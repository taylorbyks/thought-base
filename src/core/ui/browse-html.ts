import { readdir, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrontmatter } from "../pages/frontmatter.js";

/**
 * Self-contained "browse the wiki" HTML generator.
 *
 * Walks `wikiDir`, parses each `*.md` page, builds a JSON index of pages
 * (slug, title, body, frontmatter), and inlines that index PLUS the marked
 * UMD bundle PLUS a relative link to the graphify graph into a static
 * template. The output is a single HTML file the user can double-click —
 * `file://` works because nothing is fetched at runtime.
 */
export interface RenderBrowseInput {
  /** Absolute path to the wiki dir (e.g. `<vault>/wiki`). */
  wikiDir: string;
  /**
   * Optional override for the marked UMD path (tests). Defaults to walking up
   * from this module to `<package-root>/node_modules/marked/lib/marked.umd.js`.
   */
  markedUmdPath?: string;
  /**
   * Optional override for the template path (tests). Defaults to the bundled
   * `browse-template.html` next to this file.
   */
  templatePath?: string;
}

export interface BrowsePage {
  slug: string;
  title: string;
  kind: "concept" | "topic" | "index" | "qa";
  body: string;
  frontmatter: Record<string, string | number | boolean | string[]>;
}

interface BrowseData {
  pages: BrowsePage[];
  /** Relative path (from the wiki dir) to the graphify graph, or null if absent. */
  graphPath: string | null;
  /** Build timestamp for cache-busting display. */
  generatedAt: string;
}

const moduleDir = dirname(fileURLToPath(import.meta.url));

export async function renderBrowseHtml(input: RenderBrowseInput): Promise<string> {
  if (!existsSync(input.wikiDir)) {
    throw new Error(`renderBrowseHtml: wiki dir does not exist: ${input.wikiDir}`);
  }
  const pages = await collectPages(input.wikiDir);
  const data: BrowseData = {
    pages,
    graphPath: existsSync(join(input.wikiDir, "graphify-out", "graph.html"))
      ? "graphify-out/graph.html"
      : null,
    generatedAt: new Date().toISOString(),
  };

  const template = await readFile(input.templatePath ?? defaultTemplatePath(), "utf8");
  const markedSrc = await readFile(input.markedUmdPath ?? defaultMarkedUmdPath(), "utf8");

  // We escape the closing tag inside JSON so it can't terminate our
  // <script> early. Belt-and-braces; JSON itself never contains </script>
  // unless someone wrote it into a page body verbatim.
  const dataBlob = JSON.stringify(data).replace(/<\/script>/gi, "<\\/script>");
  const inject =
    `<script>\n${markedSrc}\n</script>\n` +
    `<script id="tb-data" type="application/json">${dataBlob}</script>`;

  return template.replace("<!--__TB_DATA__-->", inject);
}

function defaultTemplatePath(): string {
  return resolve(moduleDir, "browse-template.html");
}

function defaultMarkedUmdPath(): string {
  // <package-root>/node_modules/marked/lib/marked.umd.js. moduleDir is
  // `<package>/src/core/ui` (or `<package>/dist/...` if compiled).
  // Walk up until we find package.json, then descend into node_modules.
  let dir = moduleDir;
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, "package.json"))) {
      const candidate = join(dir, "node_modules", "marked", "lib", "marked.umd.js");
      if (existsSync(candidate)) return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    "renderBrowseHtml: could not locate marked UMD. Run `npm install` so node_modules/marked exists, " +
      "or pass markedUmdPath explicitly.",
  );
}

async function collectPages(wikiDir: string): Promise<BrowsePage[]> {
  const out: BrowsePage[] = [];
  await walk(wikiDir, async (full) => {
    if (extname(full).toLowerCase() !== ".md") return;
    // Skip the graphify subdir (its README would otherwise leak in).
    const rel = relative(wikiDir, full);
    if (rel.startsWith("graphify-out/") || rel.startsWith("graphify-out\\")) return;
    const text = await readFile(full, "utf8");
    const { data, body } = parseFrontmatter(text);
    const segments = rel.split(/[\\/]/);
    const filename = segments[segments.length - 1] ?? rel;
    const stem = filename.replace(/\.md$/i, "");
    const kind = classifyKind(rel);
    const slug =
      kind === "index"
        ? indexSlug(rel)
        : segments.length > 1
          ? `${segments[segments.length - 2]}/${stem}`
          : stem;
    const title = pickTitle(data.title, body, stem);
    out.push({ slug, title, kind, body, frontmatter: data });
  });
  return out;
}

async function walk(dir: string, visit: (path: string) => Promise<void>): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      // Skip graphify-out — it's not wiki content.
      if (e.name === "graphify-out") continue;
      await walk(full, visit);
    } else if (e.isFile()) {
      await visit(full);
    }
  }
  void stat; // import retained for future mtime-aware features
}

function classifyKind(rel: string): BrowsePage["kind"] {
  if (rel === "index.md" || rel.endsWith("/index.md")) return "index";
  if (rel.startsWith("concepts/")) return "concept";
  if (rel.startsWith("topics/")) return "topic";
  if (rel.startsWith("../generated/qa/") || rel.includes("/qa/")) return "qa";
  return "concept";
}

function indexSlug(rel: string): string {
  // Top-level `index.md` → slug "index". Nested `concepts/index.md` →
  // slug "concepts/index" so it doesn't collide with content pages.
  if (rel === "index.md") return "index";
  return rel.replace(/\.md$/i, "");
}

function pickTitle(
  fmTitle: string | number | boolean | string[] | undefined,
  body: string,
  stem: string,
): string {
  if (typeof fmTitle === "string" && fmTitle.length > 0) return fmTitle;
  // Fall back to first H1 in the body.
  const m = body.match(/^#\s+(.+)$/m);
  if (m) return m[1]!.trim();
  return humanize(stem);
}

function humanize(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");
}
