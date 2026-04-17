import type { EntityType } from "../entities/canonicalize.js";

// Task-oriented LLMProvider interface per DECISIONS.md §4.3.
// Each method corresponds to one routable task. Implementations own their own
// prompts, retries, and output parsing.

export interface Chunk {
  id: string;
  sourceFileId: string;
  text: string;
  /** Heading trail leading into this chunk (for context), if structure-aware split. */
  headings?: string[];
  /** Best-effort 1-based position for ordering / citation. */
  ordinal: number;
}

export interface ExtractedEntity {
  name: string;
  type: EntityType;
  contextSnippet: string;
  isPrimarySubject: boolean;
}

export interface EntityExtractionResult {
  entities: ExtractedEntity[];
  summary: string;
  tags: string[];
}

export interface Summary {
  text: string;
}

export interface Tags {
  tags: string[];
}

export interface PageDraft {
  title: string;
  existingMarkdown?: string;
  sourceChunks: Chunk[];
  relatedEntityNames: string[];
  sourceFolders: string[];
  sourceFiles: string[];
}

export interface TopicDraft {
  tag: string; // normalized, lowercase-with-dashes
  title: string; // human-readable, e.g. "Reinforcement Learning"
  concepts: { name: string; relativePath: string; summary?: string }[];
  existingMarkdown?: string;
}

export interface MergeDecision {
  same: boolean;
  chosenId?: string;
  confidence: number;
  reasoning: string;
}

export interface VaultScope {
  kind: "all" | "folder";
  folderId?: string;
}

export interface AnswerFile {
  filename: string;
  /** Absolute path where the markdown was saved. */
  savedPath: string;
  markdown: string;
  costUsd: number;
  partial: boolean;
}

export interface VaultSnapshot {
  pageCount: number;
  entityCount: number;
  recentlyChanged: string[];
}

export interface Insight {
  title: string;
  body: string;
  sources: string[];
}

export interface LLMProvider {
  name: string;
  extractEntities(chunk: Chunk): Promise<EntityExtractionResult>;
  summarizeChunk(chunk: Chunk): Promise<Summary>;
  classifyTags(chunk: Chunk): Promise<Tags>;
  writeWikiPage(draft: PageDraft): Promise<string>;
  writeTopicPage(draft: TopicDraft): Promise<string>;
  decideMerge(
    candidate: { name: string; type: EntityType; contextSnippet: string },
    existing: { id: string; name: string; type: EntityType; contextSnippet?: string }[],
  ): Promise<MergeDecision>;
  answerQuestion(question: string, scope: VaultScope): Promise<AnswerFile>;
  updateIndex(directory: string): Promise<string>;
  deepInsight(snapshot: VaultSnapshot): Promise<Insight[]>;
}
