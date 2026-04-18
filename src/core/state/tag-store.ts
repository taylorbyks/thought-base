import { readJson, writeJsonAtomic } from "./json-file.js";

/**
 * Persisted map of `tag → Set<entityId>`. Used to decide which tags cross the
 * "write a topic page" threshold (a tag that tags ≥2 entities with concept pages).
 *
 * Stored as `state/tags.json`: { "philosophy-of-science": ["e_1", "e_7"], ... }
 */
export class TagStore {
  private byTag = new Map<string, Set<string>>();

  private constructor(private readonly path: string, seed: Record<string, string[]>) {
    for (const [tag, ids] of Object.entries(seed)) {
      this.byTag.set(tag, new Set(ids));
    }
  }

  static async open(path: string): Promise<TagStore> {
    const data = await readJson<Record<string, string[]>>(path, {});
    return new TagStore(path, data);
  }

  add(tag: string, entityId: string): void {
    const norm = normalizeTag(tag);
    if (!norm) return;
    let set = this.byTag.get(norm);
    if (!set) {
      set = new Set();
      this.byTag.set(norm, set);
    }
    set.add(entityId);
  }

  entitiesFor(tag: string): string[] {
    return [...(this.byTag.get(normalizeTag(tag)) ?? [])];
  }

  /** All tags that have at least `minEntities` entities attached. */
  tagsAtLeast(minEntities: number): { tag: string; entityIds: string[] }[] {
    const out: { tag: string; entityIds: string[] }[] = [];
    for (const [tag, set] of this.byTag) {
      if (set.size >= minEntities) out.push({ tag, entityIds: [...set] });
    }
    out.sort((a, b) => a.tag.localeCompare(b.tag));
    return out;
  }

  size(): number {
    return this.byTag.size;
  }

  async save(): Promise<void> {
    const obj: Record<string, string[]> = {};
    for (const [tag, set] of this.byTag) obj[tag] = [...set].sort();
    await writeJsonAtomic(this.path, obj);
  }
}

/**
 * Normalize tags aggressively so "Philosophy of Science", "philosophy_of_science",
 * and "philosophy-of-science" all collide on the same topic page.
 */
function normalizeTag(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[_\s]+/g, "-")
    .replace(/[^\p{L}\p{N}-]+/gu, "")
    .replace(/^-+|-+$/g, "");
}
