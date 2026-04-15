import { readJson, writeJsonAtomic } from "../state/json-file.js";
import { InMemoryEntityStore } from "./in-memory-store.js";
import type { EntityRecord, EntityStore, StoredMention } from "./types.js";
import type { EntityType } from "./canonicalize.js";

interface Persisted {
  records: EntityRecord[];
  mentions: StoredMention[];
}

/**
 * Entity registry + mention log persisted as a single JSON file at
 * `.thoughtbase/state/entities.json`. In-memory operations go through an
 * InMemoryEntityStore so queries are O(1)/O(n) on a Map/array; `save()`
 * serializes the whole thing atomically.
 *
 * This is fine up to ~100k mentions (~5-10MB JSON). Above that, split the
 * file or bring back SQLite — neither is v1's concern.
 */
export class FileEntityStore implements EntityStore {
  private constructor(
    private readonly path: string,
    private readonly mem: InMemoryEntityStore,
  ) {}

  static async open(path: string): Promise<FileEntityStore> {
    const data = await readJson<Persisted>(path, { records: [], mentions: [] });
    const mem = new InMemoryEntityStore({
      records: data.records,
      mentions: data.mentions,
    });
    return new FileEntityStore(path, mem);
  }

  async save(): Promise<void> {
    await writeJsonAtomic(this.path, this.mem.snapshot());
  }

  // Proxy all EntityStore methods to the in-memory layer.
  allOfType(type: EntityType): Promise<EntityRecord[]> {
    return this.mem.allOfType(type);
  }
  upsert(input: { name: string; type: EntityType }): Promise<EntityRecord> {
    return this.mem.upsert(input);
  }
  getById(id: string): Promise<EntityRecord | undefined> {
    return this.mem.getById(id);
  }
  recordMention(m: StoredMention): Promise<void> {
    return this.mem.recordMention(m);
  }
  incrementMentions(id: string, delta: number): Promise<void> {
    return this.mem.incrementMentions(id, delta);
  }
  distinctFileCount(id: string): Promise<number> {
    return this.mem.distinctFileCount(id);
  }
  hasPrimarySubject(id: string): Promise<boolean> {
    return this.mem.hasPrimarySubject(id);
  }
}
