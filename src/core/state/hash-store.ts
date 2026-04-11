import { readJson, writeJsonAtomic } from "./json-file.js";

/**
 * Tracks content hashes of source files so `tb build` can skip unchanged ones.
 * File-backed at `.thoughtbase/state/hashes.json`. No DB required.
 *
 * Layout on disk:
 *   { "<absolute-source-path>": "<sha256 hex>" , ... }
 */
export class HashStore {
  private map: Map<string, string>;

  private constructor(
    private readonly path: string,
    initial: Record<string, string>,
  ) {
    this.map = new Map(Object.entries(initial));
  }

  static async open(path: string): Promise<HashStore> {
    const data = await readJson<Record<string, string>>(path, {});
    return new HashStore(path, data);
  }

  get(sourcePath: string): string | undefined {
    return this.map.get(sourcePath);
  }

  /** True if the recorded hash matches (i.e. the file has NOT changed since last build). */
  unchanged(sourcePath: string, currentHash: string): boolean {
    return this.map.get(sourcePath) === currentHash;
  }

  set(sourcePath: string, hash: string): void {
    this.map.set(sourcePath, hash);
  }

  delete(sourcePath: string): void {
    this.map.delete(sourcePath);
  }

  entries(): IterableIterator<[string, string]> {
    return this.map.entries();
  }

  size(): number {
    return this.map.size;
  }

  async save(): Promise<void> {
    const obj: Record<string, string> = {};
    for (const [k, v] of this.map) obj[k] = v;
    await writeJsonAtomic(this.path, obj);
  }
}
