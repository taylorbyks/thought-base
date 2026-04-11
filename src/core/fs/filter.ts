import { extname, sep } from "node:path";

export const DEFAULT_WHITELIST: readonly string[] = [
  ".md",
  ".markdown",
  ".txt",
  ".text",
  ".pdf",
  ".docx",
  ".rtf",
  ".html",
  ".htm",
  ".epub",
  ".org",
];

export const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

const EXCLUDED_SEGMENTS: readonly string[] = [
  "node_modules",
  ".git",
  "venv",
  ".venv",
  "dist",
  "build",
  "out",
  "Library",
  "__pycache__",
  ".next",
  ".cache",
  "target",
];

export interface ShouldIndexInput {
  path: string;
  sizeBytes: number;
}

export interface ShouldIndexOptions {
  whitelist?: readonly string[];
  maxBytes?: number;
  indexEverything?: boolean;
}

export type FilterReason =
  | "extension-not-whitelisted"
  | "too-large"
  | "excluded-directory";

export type ShouldIndexResult = { ok: true } | { ok: false; reason: FilterReason };

export function shouldIndex(
  input: ShouldIndexInput,
  opts: ShouldIndexOptions = {},
): ShouldIndexResult {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  if (input.sizeBytes > maxBytes) return { ok: false, reason: "too-large" };
  if (opts.indexEverything) return { ok: true };

  const segments = input.path.split(sep);
  if (segments.some((s) => EXCLUDED_SEGMENTS.includes(s))) {
    return { ok: false, reason: "excluded-directory" };
  }

  const whitelist = opts.whitelist ?? DEFAULT_WHITELIST;
  const ext = extname(input.path).toLowerCase();
  if (!whitelist.includes(ext)) return { ok: false, reason: "extension-not-whitelisted" };

  return { ok: true };
}
