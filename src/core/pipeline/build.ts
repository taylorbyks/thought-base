import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { IngestService, type IngestResult } from "./ingest.js";
import { ParserChain } from "../parsing/chain.js";
import type { DocumentParser } from "../parsing/parser.js";
import { renderBrowseHtml } from "../ui/browse-html.js";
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
import { GlmQuotaError } from "../llm/glm.js";

export interface BuildOptions {
  sourceDir: string;
  vaultRoot: string; // .thoughtbase/
  provider: LLMProvider;
  /** Override the parser. Default: ParserChain.auto() (Docling if available, then Lightweight). */
  parser?: DocumentParser;
  onProgress?: (evt: BuildEvent) => void;
  indexEverything?: boolean;
  includeCode?: boolean;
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
  | { kind: "browse"; path: string }
  | { kind: "browse-failed"; error: string }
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

    const parser = opts.parser ?? (await ParserChain.auto());
    const ingest = new IngestService({
      parser,
      provider: opts.provider,
      entityStore,
      hashStore,
      tagStore,
      indexEverything: opts.indexEverything ?? settings.indexEverything ?? false,
      includeCode: opts.includeCode ?? settings.includeCode ?? false,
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

    // Persist all three stores together — they reference the same source files
    // and need to stay consistent (a hash without its entities is worse than
    // a missing hash). Cheap for v1 scale; revisit if vaults grow huge.
    const persistState = async () => {
      await hashStore.save();
      await entityStore.save();
      await tagStore.save();
    };

    // SIGINT handler: flush state on Ctrl+C so partial progress isn't lost.
    // Re-installs each build to capture the current closures.
    const onSigint = () => {
      void persistState().finally(() => process.exit(130));
    };
    process.once("SIGINT", onSigint);

    try {
      for (const file of files) {
        let result: IngestResult;
        try {
          result = await withRetry(() => ingest.ingest(file));
        } catch (err) {
          // Quota errors don't recover — bail out fast with a clear message
          // instead of repeating the same 429 across every remaining file.
          if (err instanceof GlmQuotaError) {
            await persistState();
            throw err;
          }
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

        // Per-file checkpoint: every successful ingest is durable on disk
        // before we move on. A crash, Ctrl+C, quota error, or power loss
        // can lose at most ONE file's worth of work. Re-runs skip the rest.
        await persistState();
      }
    } finally {
      process.removeListener("SIGINT", onSigint);
    }

    // Final state flush before page authoring (defensive — per-file
    // checkpoints in the loop above already cover the common case).
    await persistState();

    let pagesAuthored = 0;

    // Author one entity's page. Returns true if work was actually attempted
    // (used to track when to checkpoint state). Failures are recorded but
    // not re-thrown — except quota errors which abort.
    const authorOne = async (entity: Awaited<ReturnType<typeof entityStore.getById>>) => {
      if (!entity) return;
      const distinctFiles = await entityStore.distinctFileCount(entity.id);
      const hasPrimary = await entityStore.hasPrimarySubject(entity.id);
      const slug = slugify(entity.name);
      const pagePath = join(paths.wikiConcepts, `${slug}.md`);
      const decision = shouldCreatePage({
        distinctSourceFiles: distinctFiles,
        anyPrimarySubject: hasPrimary,
        pageExists: existsSync(pagePath),
      });
      if (decision === "none") return;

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
        if (err instanceof GlmQuotaError) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        await failedJobs.record({
          filePath: pagePath,
          jobType: "writeWikiPage",
          errorMessage: msg,
          retryCount: 3,
        });
        opts.onProgress?.({ kind: "page-failed", title: entity.name, error: msg });
      }
    };

    // Pass 1: author pages for entities touched in this build (the normal
    // path — fresh ingests trigger fresh page work).
    for (const entityId of touchedEntities) {
      await authorOne(await entityStore.getById(entityId));
    }

    // Pass 2 (self-heal): catch entities that meet the trigger but have no
    // page on disk — usually because a prior run hit a timeout, quota error,
    // or Ctrl+C between hashStore.set() and pageWriter completing. We don't
    // re-author entities whose page already exists (idempotent), and we
    // explicitly skip ones touched in pass 1 (already attempted).
    const ENTITY_TYPES = ["person", "concept", "technology", "project", "organization", "work"] as const;
    for (const type of ENTITY_TYPES) {
      const all = await entityStore.allOfType(type);
      for (const entity of all) {
        if (touchedEntities.has(entity.id)) continue;
        const slug = slugify(entity.name);
        const pagePath = join(paths.wikiConcepts, `${slug}.md`);
        if (existsSync(pagePath)) continue; // page is fine, skip
        // Falls through to authorOne which re-checks the trigger.
        await authorOne(entity);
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

    // Self-contained browse.html — sidebar of pages + iframed graph. Always
    // regenerated; cheap, deterministic, picks up any pages added by the
    // self-heal pass. Failure is logged but doesn't fail the build.
    try {
      const html = await renderBrowseHtml({ wikiDir: paths.wiki });
      const browsePath = join(paths.wiki, "browse.html");
      await writeFile(browsePath, html, "utf8");
      opts.onProgress?.({ kind: "browse", path: browsePath });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      opts.onProgress?.({ kind: "browse-failed", error: msg });
      await failedJobs.record({
        filePath: join(paths.wiki, "browse.html"),
        jobType: "renderBrowseHtml",
        errorMessage: msg,
        retryCount: 0,
      });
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
