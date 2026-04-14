import type { EntityType } from "./canonicalize.js";

export interface EntityRecord {
  id: string;
  name: string;
  type: EntityType;
  canonical: string;
  mentionsCount: number;
}

export interface StoredMention {
  entityId: string;
  sourceFileId: string;
  chunkId: string;
  contextSnippet: string;
  isPrimarySubject: boolean;
}

/**
 * Contract for entity persistence. Production impl is `FileEntityStore`
 * (JSON-backed at `.thoughtbase/state/entities.json`). Tests use `InMemoryEntityStore`.
 */
export interface EntityStore {
  allOfType(type: EntityType): Promise<EntityRecord[]>;
  upsert(input: { name: string; type: EntityType }): Promise<EntityRecord>;
  getById(id: string): Promise<EntityRecord | undefined>;
  recordMention(mention: StoredMention): Promise<void>;
  incrementMentions(id: string, delta: number): Promise<void>;
  distinctFileCount(entityId: string): Promise<number>;
  hasPrimarySubject(entityId: string): Promise<boolean>;
}
