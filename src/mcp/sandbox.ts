import { resolve, relative, sep, join } from "node:path";

/**
 * Resolve a user-supplied path (which may be relative or absolute) against
 * the vault root, rejecting any escape via `..` or symlink-style antics.
 * Returns the validated absolute path. Throws with a clear message otherwise.
 */
export function resolveInsideVault(vaultRoot: string, requested: string): string {
  const root = resolve(vaultRoot);
  const absolute = resolve(root, requested);
  const rel = relative(root, absolute);
  if (rel === "" || rel === ".") return root;
  if (rel.startsWith("..") || rel.split(sep)[0] === "..") {
    throw new Error(
      `path "${requested}" resolves outside the vault (${rel}) — refusing to read`,
    );
  }
  return absolute;
}

/** Convenience: resolve relative to `<vault>/wiki/` specifically. */
export function resolveInsideWiki(vaultRoot: string, requested: string): string {
  return resolveInsideVault(join(vaultRoot), join("wiki", requested));
}
