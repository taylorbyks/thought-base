export type EntityType =
  | "person"
  | "concept"
  | "technology"
  | "project"
  | "organization"
  | "work";

export interface EntityRef {
  name: string;
  type: EntityType;
}

const HONORIFICS = new Set([
  "mr",
  "mrs",
  "ms",
  "miss",
  "mx",
  "dr",
  "prof",
  "professor",
  "sir",
  "dame",
  "lord",
  "lady",
]);

/**
 * Canonicalize an entity name into a key suitable for exact-match dedupe.
 * Rules from §5.2: lowercase, strip honorifics, normalize punctuation, token-sort.
 * Token-sort is ONLY applied to persons — for works/concepts the order matters
 * ("Principles of Optics" ≠ "Optics of Principles").
 */
export function canonicalize(entity: EntityRef): string {
  const lowered = entity.name.toLowerCase().normalize("NFKD");
  const stripped = lowered.replace(/[^\p{L}\p{N}\s]/gu, " ");
  const tokens = stripped
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .filter((t) => !HONORIFICS.has(t));
  const ordered = entity.type === "person" ? [...tokens].sort() : tokens;
  return `${entity.type}:${ordered.join(" ")}`;
}
