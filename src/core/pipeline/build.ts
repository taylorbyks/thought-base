import { mkdir, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { IngestService, type IngestResult } from "./ingest.js";
import { LightweightParser } from "../parsing/lightweight.js";
import { HashStore } from "../state/hash-store.js";
import { FileEntityStore } from "../entities/file-store.js";
import { FailedJobsLog } from "../state/failed-jobs.js";
import { SettingsStore } from "../state/settings-store.js";
import { TagStore } from "../state/tag-store.js";
import { vaultPaths } from "../state/paths.js";
import { shouldCreatePage } from "../pages/trigger.js";
import { WikiPageWriter } from "../pages/writer.js";
import { IndexUpdater } from "../pages/index-updater.js";
import { TopicAuthoringPass } from "../pages/topic-author.js";
import { withRetry } from "../retry/retry.js";
import type { LLMProvider } from "../llm/provider.js";

export interface BuildOptions {
  sourceDir: string;
  vaultRoot: string; // .thoughtbase/
  provider: LLMProvider;
  onProgress?: (evt: BuildEvent) => void;
  indexEverything?: boolean;
}

export type BuildEvent =
  | { kind: "start"; totalFiles: number }
  | { kind: "skip"; path: string; reason: string }
  | { kind: "ingest"; path: string; entities: number; chunks: number }
  | { kind: "ingest-failed"; path: string; error: string }
  | { kind: "page"; title: string; path: string }
  | { kind: "page-failed"; title: string; error: string }
  | { kind: "topic"; tag: string; path: string }
  | { kind: "topic-failed"; tag: string; error: string }
  | { kind: "index"; directory: string }
  | { kind: "done"; ingested: number; skipped: number; failed: number; pages: number; topics: number };

export interface BuildResult {
  ingested: number;
  skipped: number;
  failed: number;
  pagesAuthored: number;
  topicsAuthored: number;
}

/**
 * Orchestrates a full `tb build`:
 *   enumerate files → per-file ingest (hash skip + extract) → page authoring
 *   for newly-triggered entities → rewrite any touched index.md files.
 *
 * All state lives under <vaultRoot>/state/. Idempotent: running twice with no
 * source changes is a no-op thanks to the hash store.
 */
export class BuildRunner {
  async run(opts: BuildOptions): Promise<BuildResult> {
    const paths = vaultPaths(opts.vaultRoot);
    await mkdir(paths.state, { recursive: true });
    await mkdir(paths.wikiConcepts, { recursive: true });
    await mkdir(paths.wikiTopics, { recursive: true });
    await mkdir(paths.generatedQa, { recursive: true });

    const hashStore = await HashStore.open(paths.hashesJson);
    const entityStore = await FileEntityStore.open(paths.entitiesJson);
    const tagStore = await TagStore.open(paths.tagsJson);
    const failedJobs = new FailedJobsLog(paths.failedJsonl);
    const settings = await new SettingsStore(paths.settingsJson).load();

    const ingest = new IngestService({
      parser: new LightweightParser(),
      provider: opts.provider,
      entityStore,
      hashStore,
      tagStore,
      indexEverything: opts.indexEverything ?? settings.indexEverything ?? false,
      ...(settings.maxFileBytes !== undefined ? { maxFileBytes: settings.maxFileBytes } : {}),
    });
    const pageWriter = new WikiPageWriter({
      router: opts.provider,
      vaultRoot: opts.vaultRoot,
    });
    const indexUpdater = new IndexUpdater({ router: opts.provider });

    const files = await walk(resolve(opts.sourceDir), opts.vaultRoot);
    opts.onProgress?.({ kind: "start", totalFiles: files.length });

    let ingested = 0;
    let skipped = 0;
    let failed = 0;
    const touchedEntities = new Set<string>();

    for (const file of files) {
      let result: IngestResult;
      try {
        result = await withRetry(() => ingest.ingest(file));
      } catch (err) {
        failed++;
        const msg = err instanceof Error ? err.message : String(err);
        await failedJobs.record({
          filePath: file,
          jobType: "ingest",
          errorMessage: msg,
          retryCount: 3,
        });
        opts.onProgress?.({ kind: "ingest-failed", path: file, error: msg });
        continue;
      }

      if (result.skipped) {
        skipped++;
        opts.onProgress?.({ kind: "skip", path: file, reason: result.skipped });
        continue;
      }
      ingested++;
      opts.onProgress?.({
        kind: "ingest",
        path: file,
        entities: result.entitiesTouched,
        chunks: result.chunks,
      });
      for (const id of result.touchedEntityIds) touchedEntities.add(id);
    }

    // Persist ingest state before any page authoring.
    await hashStore.save();
    await entityStore.save();
    await tagStore.save();

    let pagesAuthored = 0;
    for (const entityId of touchedEntities) {
      const entity = await entityStore.getById(entityId);
      if (!entity) continue;
      const distinctFiles = await entityStore.distinctFileCount(entityId);
      const hasPrimary = await entityStore.hasPrimarySubject(entityId);
      const slug = slugify(entity.name);
      const pagePath = join(paths.wikiConcepts, `${slug}.md`);
      const decision = shouldCreatePage({
        distinctSourceFiles: distinctFiles,
        anyPrimarySubject: hasPrimary,
        pageExists: existsSync(pagePath),
      });
      if (decision === "none") continue;

      try {
        const out = await withRetry(() =>
          pageWriter.authorPage({
            title: entity.name,
            entityType: entity.type,
            sourceChunks: [],
            relatedEntityNames: [],
            sourceFolders: [opts.sourceDir],
            sourceFiles: [],
            mentionsCount: entity.mentionsCount,
          }),
        );
        pagesAuthored++;
        indexUpdater.enqueue(dirname(out.path));
        opts.onProgress?.({ kind: "page", title: entity.name, path: out.path });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await failedJobs.record({
          filePath: pagePath,
          jobType: "writeWikiPage",
          errorMessage: msg,
          retryCount: 3,
        });
        opts.onProgress?.({ kind: "page-failed", title: entity.name, error: msg });
      }
    }

    // Topic authoring: any tag shared by ≥2 concepts-with-pages → a topic page.
    const topicPass = new TopicAuthoringPass();
    const topicResult = await topicPass.run({
      provider: opts.provider,
      tagStore,
      entityStore,
      wikiDir: paths.wiki,
      onProgress: (ev) => {
        if (ev.kind === "topic") {
          opts.onProgress?.({ kind: "topic", tag: ev.tag, path: ev.path });
          indexUpdater.enqueue(paths.wikiTopics);
        } else if (ev.kind === "topic-failed") {
          opts.onProgress?.({ kind: "topic-failed", tag: ev.tag, error: ev.error });
          void failedJobs.record({
            filePath: paths.wikiTopics,
            jobType: "writeTopicPage",
            errorMessage: `${ev.tag}: ${ev.error}`,
            retryCount: 3,
          });
        }
      },
    });

    // Always refresh the top-level wiki/index.md whenever pages moved.
    if (indexUpdater.pendingCount() > 0) {
      indexUpdater.enqueue(paths.wiki);
      try {
        await indexUpdater.flush();
        opts.onProgress?.({ kind: "index", directory: paths.wiki });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await failedJobs.record({
          filePath: paths.wiki,
          jobType: "updateIndex",
          errorMessage: msg,
          retryCount: 3,
        });
      }
    }

    opts.onProgress?.({
      kind: "done",
      ingested,
      skipped,
      failed,
      pages: pagesAuthored,
      topics: topicResult.topicsAuthored,
    });
    return { ingested, skipped, failed, pagesAuthored, topicsAuthored: topicResult.topicsAuthored };
  }
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

async function walk(root: string, excludeVaultRoot: string): Promise<string[]> {
  const out: string[] = [];
  const excl = resolve(excludeVaultRoot);
  async function recurse(dir: string): Promise<void> {
    if (resolve(dir) === excl) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        await recurse(full);
      } else if (e.isFile()) {
        out.push(full);
      }
    }
  }
  await recurse(root);
  return out;
}
