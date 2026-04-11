import { join } from "node:path";

/**
 * Canonical paths inside a `.thoughtbase/` vault directory.
 * Per-project vault layout (replaces the old ~/KnowledgeOS/ central vault).
 */
export interface VaultPaths {
  root: string; // .../.thoughtbase
  wiki: string; // .../.thoughtbase/wiki
  wikiConcepts: string; // .../.thoughtbase/wiki/concepts   (one page per entity)
  wikiTopics: string; // .../.thoughtbase/wiki/topics       (one page per shared tag)
  wikiIndex: string; // .../.thoughtbase/wiki/index.md
  generated: string; // .../.thoughtbase/generated
  generatedQa: string; // .../.thoughtbase/generated/qa
  state: string; // .../.thoughtbase/state
  hashesJson: string; // .../.thoughtbase/state/hashes.json
  entitiesJson: string; // .../.thoughtbase/state/entities.json
  tagsJson: string; // .../.thoughtbase/state/tags.json
  failedJsonl: string; // .../.thoughtbase/state/failed.jsonl
  settingsJson: string; // .../.thoughtbase/state/settings.json
}

export const VAULT_DIRNAME = ".thoughtbase";

export function vaultPaths(vaultRoot: string): VaultPaths {
  const wiki = join(vaultRoot, "wiki");
  const generated = join(vaultRoot, "generated");
  const state = join(vaultRoot, "state");
  return {
    root: vaultRoot,
    wiki,
    wikiConcepts: join(wiki, "concepts"),
    wikiTopics: join(wiki, "topics"),
    wikiIndex: join(wiki, "index.md"),
    generated,
    generatedQa: join(generated, "qa"),
    state,
    hashesJson: join(state, "hashes.json"),
    entitiesJson: join(state, "entities.json"),
    tagsJson: join(state, "tags.json"),
    failedJsonl: join(state, "failed.jsonl"),
    settingsJson: join(state, "settings.json"),
  };
}
