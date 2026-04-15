import { distance as levenshtein } from "fastest-levenshtein";
import { canonicalize, type EntityRef, type EntityType } from "./canonicalize.js";

export interface EntityRecord {
  id: string;
  name: string;
  type: EntityType;
  canonical: string;
  mentionsCount: number;
}

export type ReconcileResult =
  | {
      kind: "match";
      id: string;
      stage: "exact" | "fuzzy" | "arbitrated";
      confidence?: number;
    }
  | { kind: "new" };

export interface ArbitrationInput {
  candidate: EntityRef;
  existing: EntityRecord[];
}
export interface ArbitrationDecision {
  same: boolean;
  chosenId?: string;
  confidence: number;
  reasoning: string;
}
export type Arbitrator = (input: ArbitrationInput) => Promise<ArbitrationDecision>;

export interface ReconcileOptions {
  arbitrator?: Arbitrator;
  fuzzyThreshold?: number; // auto-link above this
  arbitrationFloor?: number; // ask LLM above this
}

const DEFAULT_FUZZY = 0.85;
const DEFAULT_FLOOR = 0.4;

function tokenSortKey(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(" ");
}

function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  if (max === 0) return 1;
  return 1 - levenshtein(a, b) / max;
}

export async function reconcile(
  candidate: EntityRef,
  existing: readonly EntityRecord[],
  opts: ReconcileOptions = {},
): Promise<ReconcileResult> {
  const fuzzyThreshold = opts.fuzzyThreshold ?? DEFAULT_FUZZY;
  const arbitrationFloor = opts.arbitrationFloor ?? DEFAULT_FLOOR;
  const key = canonicalize(candidate);
  const sameType = existing.filter((e) => e.type === candidate.type);

  // Stage 1: exact canonical.
  const exact = sameType.find((e) => e.canonical === key);
  if (exact) return { kind: "match", id: exact.id, stage: "exact" };

  // Stage 2: fuzzy via token-sorted strings.
  const candSorted = tokenSortKey(candidate.name);
  const scored = sameType.map((e) => ({
    record: e,
    score: similarity(candSorted, tokenSortKey(e.name)),
  }));
  scored.sort((a, b) => b.score - a.score);

  const best = scored[0];
  if (best && best.score >= fuzzyThreshold) {
    return { kind: "match", id: best.record.id, stage: "fuzzy", confidence: best.score };
  }

  // Stage 3: grey zone → LLM arbitration.
  const candidates = scored.filter((s) => s.score >= arbitrationFloor).map((s) => s.record);
  if (candidates.length > 0 && opts.arbitrator) {
    const decision = await opts.arbitrator({ candidate, existing: candidates });
    if (decision.same && decision.chosenId) {
      return {
        kind: "match",
        id: decision.chosenId,
        stage: "arbitrated",
        confidence: decision.confidence,
      };
    }
  }

  return { kind: "new" };
}
