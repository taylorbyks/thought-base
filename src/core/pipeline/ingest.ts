import { stat } from "node:fs/promises";
import type { DocumentParser } from "../parsing/parser.js";
import type { LLMProvider, ExtractedEntity } from "../llm/provider.js";
import { chunk } from "../chunking/chunker.js";
import { shouldIndex, type FilterReason, DEFAULT_MAX_BYTES } from "../fs/filter.js";
import { hashFile } from "../fs/hash.js";
import { reconcile } from "../entities/reconcile.js";
import type { EntityStore } from "../entities/types.js";
import type { HashStore } from "../state/hash-store.js";
import type { TagStore } from "../state/tag-store.js";

export interface IngestServiceOptions {
  parser: DocumentParser;
  provider: LLMProvider;
  entityStore: EntityStore;
  hashStore: HashStore;
  /** Optional — when provided, chunk-level tags are recorded per touched entity. */
  tagStore?: TagStore;
  indexEverything?: boolean;
  includeCode?: boolean;
  maxFileBytes?: number;
  /**
   * If the parsed text exceeds this many characters (~4 chars/token), fall
   * back to per-chunk extraction. Otherwise one LLM call handles the file.
   */
  perFileCharLimit?: number;
}

export type IngestSkipReason = FilterReason | "unchanged";

export type IngestResult =
  | { skipped: IngestSkipReason }
  | {
      skipped?: undefined;
      sourceFile: string;
      sourceHash: string;
      chunks: number;
      entitiesTouched: number;
      touchedEntityIds: string[];
    };

const DEFAULT_PER_FILE_CHAR_LIMIT = 600_000; // ~150k tokens

/**
 * Per-file ingest pipeline (post-split design):
 *  1. filter → 2. hash → 3. skip if unchanged → 4. parse → 5. one LLM call
 *  per file (or per chunk for oversized ones) → 6. canonicalize + reconcile
 *  → 7. record mentions + update hash store.
 *
 * Page authoring and index.md updates happen in BuildRunner, not here — keeps
 * this class focused on "one file, in and out".
 */
export class IngestService {
  constructor(private readonly opts: IngestServiceOptions) {}

  async ingest(sourceFile: string): Promise<IngestResult> {
    const maxBytes = this.opts.maxFileBytes ?? DEFAULT_MAX_BYTES;
    const s = await stat(sourceFile);
    const filtered = shouldIndex(
      { path: sourceFile, sizeBytes: s.size },
      {
        indexEverything: this.opts.indexEverything ?? false,
        includeCode: this.opts.includeCode ?? false,
        maxBytes,
      },
    );
    if (!filtered.ok) return { skipped: filtered.reason };

    const sourceHash = await hashFile(sourceFile);
    if (this.opts.hashStore.unchanged(sourceFile, sourceHash)) {
      return { skipped: "unchanged" };
    }

    const parsed = await this.opts.parser.parse(sourceFile);
    const perFileLimit = this.opts.perFileCharLimit ?? DEFAULT_PER_FILE_CHAR_LIMIT;

    const extractedChunks =
      parsed.text.length <= perFileLimit
        ? [
            {
              id: `${sourceHash}:1`,
              sourceFileId: sourceHash,
              ordinal: 1,
              text: parsed.text,
              headings: [],
            },
          ]
        : chunk(parsed.text).map((c) => ({
            id: `${sourceHash}:${c.ordinal}`,
            sourceFileId: sourceHash,
            ordinal: c.ordinal,
            text: c.text,
            headings: c.headings,
          }));

    const aggregated = new Map<
      string,
      { entity: ExtractedEntity; chunkIds: string[]; tags: Set<string> }
    >();
    for (const ec of extractedChunks) {
      const res = await this.opts.provider.extractEntities(ec);
      const chunkTags = res.tags ?? [];
      for (const e of res.entities) {
        const key = `${e.type}::${e.name.toLowerCase()}`;
        const existing = aggregated.get(key);
        if (existing) {
          if (e.isPrimarySubject) existing.entity.isPrimarySubject = true;
          existing.chunkIds.push(ec.id);
          for (const t of chunkTags) existing.tags.add(t);
        } else {
          aggregated.set(key, {
            entity: { ...e },
            chunkIds: [ec.id],
            tags: new Set(chunkTags),
          });
        }
      }
    }

    const touchedEntityIds: string[] = [];
    for (const { entity, chunkIds, tags } of aggregated.values()) {
      const existing = await this.opts.entityStore.allOfType(entity.type);
      const decision = await reconcile(
        { name: entity.name, type: entity.type },
        existing,
      );
      let entityId: string;
      if (decision.kind === "match") {
        entityId = decision.id;
      } else {
        const created = await this.opts.entityStore.upsert({
          name: entity.name,
          type: entity.type,
        });
        entityId = created.id;
      }
      await this.opts.entityStore.incrementMentions(entityId, 1);
      await this.opts.entityStore.recordMention({
        entityId,
        sourceFileId: sourceHash,
        chunkId: chunkIds[0] ?? `${sourceHash}:1`,
        contextSnippet: entity.contextSnippet,
        isPrimarySubject: entity.isPrimarySubject,
      });
      if (this.opts.tagStore) {
        for (const tag of tags) this.opts.tagStore.add(tag, entityId);
      }
      touchedEntityIds.push(entityId);
    }

    this.opts.hashStore.set(sourceFile, sourceHash);

    return {
      sourceFile,
      sourceHash,
      chunks: extractedChunks.length,
      entitiesTouched: touchedEntityIds.length,
      touchedEntityIds,
    };
  }
}
