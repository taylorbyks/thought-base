import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Read JSON from disk. Returns `fallback` if the file doesn't exist or fails to parse.
 * Corruption is treated as "start fresh" — we never want a malformed state file to
 * block a build.
 */
export async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    const txt = await readFile(path, "utf8");
    return JSON.parse(txt) as T;
  } catch {
    return fallback;
  }
}

/**
 * Write JSON atomically: stringify → write to `<path>.tmp` → rename over target.
 * Rename is atomic on POSIX, so readers never see a half-written file.
 */
export async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  await rename(tmp, path);
}
