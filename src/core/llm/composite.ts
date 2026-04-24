import type {
  AnswerFile,
  Chunk,
  EntityExtractionResult,
  Insight,
  LLMProvider,
  MergeDecision,
  PageDraft,
  Summary,
  Tags,
  TopicDraft,
  VaultScope,
  VaultSnapshot,
} from "./provider.js";
import type { EntityType } from "../entities/canonicalize.js";

export interface CompositeOptions {
  /** Tier 1: cheap JSON schema work — extract entities, summarize, tag. */
  tier1: LLMProvider;
  /** Tier 2: prose and agentic calls — page authoring, Ask, merge, index. */
  tier2: LLMProvider;
}

/**
 * Routes LLM calls across two providers per the split rule in DECISIONS.md §4.2:
 *   JSON-schema outputs → Tier 1; prose or structural decisions → Tier 2.
 *
 * Used to run bulk ingestion against a cheap/fast model (GLM) while keeping
 * Claude for wiki authoring and the Ask agent, without any caller needing to
 * know routing exists.
 */
export class CompositeProvider implements LLMProvider {
  public readonly name: string;

  constructor(private readonly opts: CompositeOptions) {
    this.name = `composite(tier1=${opts.tier1.name}, tier2=${opts.tier2.name})`;
  }

  // ---- Tier 1 -----------------------------------------------------------
  extractEntities(chunk: Chunk): Promise<EntityExtractionResult> {
    return this.opts.tier1.extractEntities(chunk);
  }
  summarizeChunk(chunk: Chunk): Promise<Summary> {
    return this.opts.tier1.summarizeChunk(chunk);
  }
  classifyTags(chunk: Chunk): Promise<Tags> {
    return this.opts.tier1.classifyTags(chunk);
  }

  // ---- Tier 2 -----------------------------------------------------------
  writeWikiPage(draft: PageDraft): Promise<string> {
    return this.opts.tier2.writeWikiPage(draft);
  }
  writeTopicPage(draft: TopicDraft): Promise<string> {
    return this.opts.tier2.writeTopicPage(draft);
  }
  decideMerge(
    candidate: { name: string; type: EntityType; contextSnippet: string },
    existing: { id: string; name: string; type: EntityType; contextSnippet?: string }[],
  ): Promise<MergeDecision> {
    return this.opts.tier2.decideMerge(candidate, existing);
  }
  answerQuestion(question: string, scope: VaultScope): Promise<AnswerFile> {
    return this.opts.tier2.answerQuestion(question, scope);
  }
  updateIndex(directory: string): Promise<string> {
    return this.opts.tier2.updateIndex(directory);
  }
  deepInsight(snapshot: VaultSnapshot): Promise<Insight[]> {
    return this.opts.tier2.deepInsight(snapshot);
  }
}
