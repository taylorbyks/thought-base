/**
 * Page-creation trigger logic per §5.2 step 6:
 *  - authoritative: entity is the explicit subject of a source file → auto-create on first ingest
 *  - threshold:     entity has ≥3 distinct source files AND is_primary_subject → auto-create
 *  - lazy:          Ask references entity with no page, or user clicks "expand" → create on demand
 *
 * Threshold-drop rule (§5.4): the threshold governs *creation*, not survival. Once created,
 * pages stay until the entity reaches zero live sources — handled elsewhere.
 */
export interface TriggerInput {
  distinctSourceFiles: number;
  anyPrimarySubject: boolean;
  pageExists: boolean;
  lazy?: boolean;
}

export type TriggerResult = "create" | "none";

const THRESHOLD_FILES = 3;

export function shouldCreatePage(input: TriggerInput): TriggerResult {
  if (input.pageExists) return "none";
  if (input.lazy) return "create";
  if (input.anyPrimarySubject && input.distinctSourceFiles >= 1) return "create";
  if (input.distinctSourceFiles >= THRESHOLD_FILES && input.anyPrimarySubject) return "create";
  return "none";
}
