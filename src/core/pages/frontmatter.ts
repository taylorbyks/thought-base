/**
 * Tiny YAML frontmatter helpers shared by the page writer, topic author, and
 * browse-html renderer. Deliberately minimal — no external YAML lib. Handles
 * the shape ThoughtBase actually emits: `--- key: value` lines with optional
 * inline arrays/strings. If a page is hand-edited into something more exotic
 * the parsers fall back to "no frontmatter" rather than throwing.
 */

export interface ParsedFrontmatter {
  /** Raw key→value map. Values are strings, numbers, booleans, or string arrays. */
  data: Record<string, string | number | boolean | string[]>;
  /** The body text with the frontmatter block removed. */
  body: string;
}

/**
 * Strip a leading `--- ... ---` YAML block from markdown, returning the body.
 * Idempotent on input that doesn't start with frontmatter.
 */
export function stripFrontmatter(md: string): string {
  if (!md.startsWith("---")) return md;
  const end = md.indexOf("\n---", 3);
  if (end === -1) return md;
  return md.slice(end + 4).replace(/^\n+/, "");
}

/**
 * Parse a markdown string into `{ data, body }`. The data map only handles
 * the limited shape ThoughtBase emits (scalars + simple inline arrays).
 * Anything beyond that lands in `data` as the raw string.
 */
export function parseFrontmatter(md: string): ParsedFrontmatter {
  if (!md.startsWith("---")) return { data: {}, body: md };
  const end = md.indexOf("\n---", 3);
  if (end === -1) return { data: {}, body: md };
  const block = md.slice(3, end + 1).trim();
  const body = md.slice(end + 4).replace(/^\n+/, "");
  const data: ParsedFrontmatter["data"] = {};

  for (const raw of block.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    data[key] = parseValue(value);
  }

  return { data, body };
}

function parseValue(v: string): string | number | boolean | string[] {
  if (v === "") return "";
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d+$/.test(v)) return Number(v);
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    // Split on commas at the top level. Doesn't handle nested arrays — fine
    // for our use, since frontmatter values are flat.
    return inner.split(",").map((s) => stripQuotes(s.trim()));
  }
  return stripQuotes(v);
}

function stripQuotes(s: string): string {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}
