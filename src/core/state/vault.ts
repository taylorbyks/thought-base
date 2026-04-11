import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { VAULT_DIRNAME } from "./paths.js";

/**
 * Walks up from `start` (default: cwd) looking for a `.thoughtbase/` dir.
 * Used by the MCP server and CLI commands to discover the vault without any
 * config — same intuition as git's `.git` walk.
 *
 * Returns the absolute path to the `.thoughtbase/` directory, or null if none found.
 */
export function discoverVault(start: string = process.cwd()): string | null {
  let dir = resolve(start);
  // Iterate until filesystem root.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const candidate = `${dir}/${VAULT_DIRNAME}`;
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Resolve a vault for the given source folder. If `source` already contains a
 * `.thoughtbase/`, reuse it; otherwise create one here (tb build's default).
 */
export function vaultForSource(source: string): string {
  return resolve(source, VAULT_DIRNAME);
}
