import { readdir, readFile, stat } from "node:fs/promises";
import { join, extname, relative } from "node:path";

export interface SearchHit {
  path: string;
  line: number;
  snippet: string;
}

const TEXT_EXTENSIONS = new Set([".md", ".markdown", ".txt", ".text", ".org"]);

/**
 * Simple case-insensitive substring search over every text-like file under
 * `root`. Returns each matching line with a ~120-char window of surrounding
 * context. Cheap and good-enough for a small vault; no indexing needed.
 */
export async function searchVault(
  root: string,
  query: string,
  opts: { maxHits?: number } = {},
): Promise<SearchHit[]> {
  const maxHits = opts.maxHits ?? 50;
  const needle = query.toLowerCase();
  const hits: SearchHit[] = [];
  await walk(root, async (path) => {
    if (hits.length >= maxHits) return;
    if (!TEXT_EXTENSIONS.has(extname(path).toLowerCase())) return;
    const text = await readFile(path, "utf8");
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const lower = line.toLowerCase();
      const idx = lower.indexOf(needle);
      if (idx === -1) continue;
      const start = Math.max(0, idx - 40);
      const end = Math.min(line.length, idx + needle.length + 80);
      const snippet = (start > 0 ? "…" : "") + line.slice(start, end) + (end < line.length ? "…" : "");
      hits.push({ path: relative(root, path), line: i + 1, snippet });
      if (hits.length >= maxHits) return;
    }
  });
  return hits;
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
      await walk(full, visit);
    } else if (e.isFile()) {
      await visit(full);
    }
  }
  void stat; // keep import for future mtime-based features
}
