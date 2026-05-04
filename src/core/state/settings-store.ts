import { readJson, writeJsonAtomic } from "./json-file.js";

export interface Settings {
  /** claude CLI args appended to every exec. Lets users force model etc. */
  claudeExtraArgs?: string[];
  /** Skip files larger than this many bytes. Default 10MB. */
  maxFileBytes?: number;
  /** Disable the whitelist — ingest every file under the source dir. */
  indexEverything?: boolean;
  /** Add common source-code extensions (.py, .ts, .go, ...) to the whitelist. */
  includeCode?: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  claudeExtraArgs: [],
  maxFileBytes: 10 * 1024 * 1024,
  indexEverything: false,
  includeCode: false,
};

export class SettingsStore {
  constructor(private readonly path: string) {}

  async load(): Promise<Settings> {
    const saved = await readJson<Partial<Settings>>(this.path, {});
    return { ...DEFAULT_SETTINGS, ...saved };
  }

  async save(settings: Settings): Promise<void> {
    await writeJsonAtomic(this.path, settings);
  }

  async patch(patch: Partial<Settings>): Promise<Settings> {
    const current = await this.load();
    const next = { ...current, ...patch };
    await this.save(next);
    return next;
  }
}
