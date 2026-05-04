import { readdir, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { shouldIndex } from "../fs/filter.js";

export interface ScanResult {
  totalFiles: number;
  matchedFiles: number;
  byExtension: Record<string, number>;
  /** Approx bytes/4, matches §9.1 estimate. */
  estimatedTokens: number;
  /** Sum of file sizes in bytes, for UX display. */
  totalBytes: number;
  skipped: {
    tooLarge: number;
    nonWhitelisted: number;
    excludedDir: number;
  };
}

export interface ScanOptions {
  indexEverything?: boolean;
  includeCode?: boolean;
}

const CHARS_PER_TOKEN = 4;

export async function scanFolder(
  root: string,
  opts: ScanOptions = {},
): Promise<ScanResult> {
  const result: ScanResult = {
    totalFiles: 0,
    matchedFiles: 0,
    byExtension: {},
    estimatedTokens: 0,
    totalBytes: 0,
    skipped: { tooLarge: 0, nonWhitelisted: 0, excludedDir: 0 },
  };

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      result.totalFiles++;
      let sizeBytes = 0;
      try {
        sizeBytes = (await stat(full)).size;
      } catch {
        continue;
      }
      const decision = shouldIndex(
        { path: full, sizeBytes },
        { indexEverything: opts.indexEverything ?? false, includeCode: opts.includeCode ?? false },
      );
      if (decision.ok) {
        result.matchedFiles++;
        const ext = extname(full).toLowerCase();
        result.byExtension[ext] = (result.byExtension[ext] ?? 0) + 1;
        result.estimatedTokens += Math.ceil(sizeBytes / CHARS_PER_TOKEN);
        result.totalBytes += sizeBytes;
      } else {
        switch (decision.reason) {
          case "too-large":
            result.skipped.tooLarge++;
            break;
          case "excluded-directory":
            result.skipped.excludedDir++;
            break;
          case "extension-not-whitelisted":
            result.skipped.nonWhitelisted++;
            break;
        }
      }
    }
  }

  await walk(root);
  return result;
}
