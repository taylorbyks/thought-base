import { canonicalize, type EntityType } from "./canonicalize.js";
import type { EntityRecord, EntityStore, StoredMention } from "./types.js";

/**
 * Process-memory entity store. Used in unit tests and as the in-RAM working
 * layer of FileEntityStore.
 */
export class InMemoryEntityStore implements EntityStore {
  private records = new Map<string, EntityRecord>();
  private byCanonical = new Map<string, string>(); // `${type}::${canonical}` -> id
  private mentions: StoredMention[] = [];
  private nextId = 1;

  constructor(seed?: { records?: EntityRecord[]; mentions?: StoredMention[] }) {
    for (const r of seed?.records ?? []) {
      this.records.set(r.id, r);
      this.byCanonical.set(`${r.type}::${r.canonical}`, r.id);
    }
    for (const m of seed?.mentions ?? []) this.mentions.push(m);
  }

  async allOfType(type: EntityType): Promise<EntityRecord[]> {
    return [...this.records.values()].filter((r) => r.type === type);
  }

  async upsert(input: { name: string; type: EntityType }): Promise<EntityRecord> {
    const canonical = canonicalize(input);
    const key = `${input.type}::${canonical}`;
    const existingId = this.byCanonical.get(key);
    if (existingId) return this.records.get(existingId)!;

    const id = `e_${this.nextId++}`;
    const rec: EntityRecord = {
      id,
      name: input.name,
      type: input.type,
      canonical,
      mentionsCount: 0,
    };
    this.records.set(id, rec);
    this.byCanonical.set(key, id);
    return rec;
  }

  async getById(id: string): Promise<EntityRecord | undefined> {
    return this.records.get(id);
  }

  async recordMention(m: StoredMention): Promise<void> {
    this.mentions.push(m);
  }

  async incrementMentions(id: string, delta: number): Promise<void> {
    const r = this.records.get(id);
    if (r) r.mentionsCount += delta;
  }

  async distinctFileCount(entityId: string): Promise<number> {
    const files = new Set<string>();
    for (const m of this.mentions) if (m.entityId === entityId) files.add(m.sourceFileId);
    return files.size;
  }

  async hasPrimarySubject(entityId: string): Promise<boolean> {
    return this.mentions.some((m) => m.entityId === entityId && m.isPrimarySubject);
  }

  // --- serialization surface (used by FileEntityStore) ---

  snapshot(): { records: EntityRecord[]; mentions: StoredMention[] } {
    return {
      records: [...this.records.values()],
      mentions: [...this.mentions],
    };
  }

  listMentions(): readonly StoredMention[] {
    return this.mentions;
  }
}
