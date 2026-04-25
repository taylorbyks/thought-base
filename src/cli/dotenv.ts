import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Tiny zero-dep .env loader. Reads `<dir>/.env` (default: cwd) and writes
 * any keys it finds into `process.env` UNLESS the variable is already set
 * — shell env wins, file env fills gaps.
 *
 * Supports the common shape:
 *   KEY=value
 *   KEY="quoted value with = signs"
 *   KEY='single-quoted value'
 *   # comments and blank lines are ignored
 *
 * Does NOT do variable substitution (`${OTHER}`) on purpose — keeps surprise out.
 * For richer needs, swap in `dotenv` later; the API stays the same.
 */
export function loadDotenv(dir: string = process.cwd()): { loaded: string[]; path: string | null } {
  const path = join(dir, ".env");
  if (!existsSync(path)) return { loaded: [], path: null };

  const text = readFileSync(path, "utf8");
  const loaded: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
      loaded.push(key);
    }
  }
  return { loaded, path };
}
