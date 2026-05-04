#!/usr/bin/env node
/**
 * ThoughtBase CLI — `tb`. Two products: this, plus the MCP server.
 *
 *   tb build [path]           Build/refresh the wiki for a source directory.
 *                             Default: cwd. Creates .thoughtbase/ there.
 *   tb ask <question>         Ask your vault. Prints markdown to stdout.
 *   tb search <query>         Full-text search the wiki.
 *   tb read <path>            Print a wiki file (sandboxed to .thoughtbase/wiki).
 *   tb status                 Show hash / entity / failure counts.
 *   tb version / tb help
 *
 * The MCP server (`thoughtbase-mcp`) exposes the same read surface to any
 * MCP-capable agent (Claude Code, Cursor, ...).
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { BuildRunner, type BuildEvent } from "../core/pipeline/build.js";
import { ClaudeCliProvider } from "../core/llm/claude-cli.js";
import { GlmProvider, GlmQuotaError } from "../core/llm/glm.js";
import { CompositeProvider } from "../core/llm/composite.js";
import type { LLMProvider } from "../core/llm/provider.js";
import { isDoclingAvailable } from "../core/parsing/docling.js";
import { ParserChain } from "../core/parsing/chain.js";
import { searchVault } from "../mcp/search.js";
import { resolveInsideVault } from "../mcp/sandbox.js";
import { HashStore } from "../core/state/hash-store.js";
import { FailedJobsLog } from "../core/state/failed-jobs.js";
import { FileEntityStore } from "../core/entities/file-store.js";
import { vaultPaths } from "../core/state/paths.js";
import { discoverVault, vaultForSource } from "../core/state/vault.js";
import { runGraphify, graphifyInstallHint } from "./graphify.js";
import { patchGraphifyHtml } from "../core/ui/graph-patch.js";
import { Spinner, BUILD_PHRASES, GRAPHIFY_PHRASES } from "./spinner.js";
import { loadDotenv } from "./dotenv.js";

// Auto-load <cwd>/.env at process start so users' GLM_API_KEY etc. take
// effect without `export`. Shell env always wins (loadDotenv() never
// overwrites already-set vars).
const envSource = loadDotenv();

async function main(): Promise<void> {
  const [, , cmd, ...rest] = process.argv;
  try {
    switch (cmd) {
      case "build":
        await cmdBuild(rest);
        break;
      case "ask":
        await cmdAsk(rest);
        break;
      case "search":
        await cmdSearch(rest);
        break;
      case "read":
        await cmdRead(rest);
        break;
      case "status":
        await cmdStatus(rest);
        break;
      case "providers":
        await cmdProviders(rest);
        break;
      case "ui":
        await cmdUi(rest);
        break;
      case "version":
      case "--version":
      case "-v":
        console.log("thoughtbase cli v0.0.2");
        break;
      case undefined:
      case "help":
      case "--help":
      case "-h":
        cmdHelp();
        break;
      default:
        console.error(`unknown command: ${cmd}\n`);
        cmdHelp();
        process.exitCode = 1;
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

function cmdHelp(): void {
  process.stdout.write(`thoughtbase (tb) — build + query a per-project wiki with Claude Code

Usage:
  tb build [path]            Build the wiki for <path> (default: cwd).
                             Creates <path>/.thoughtbase/ and populates wiki/.
                             Incremental: unchanged files are skipped via hash.
                             Auto-runs graphify at the end (see --no-graph).

    --no-graph               Skip the graphify visualization step.
    --index-everything       Disable the extension whitelist.
    --include-code           Add common source-code extensions (.py, .ts, .go, ...).
  tb ask <question>          Ask your vault. Markdown to stdout; save path to stderr.
  tb search <query>          Full-text search the wiki.
  tb read <vault-path>       Print a file from .thoughtbase/wiki/ (sandboxed).
  tb status                  Stats for the nearest .thoughtbase/ above cwd.
  tb providers               Show which LLM/parser is active and what env is loaded.
  tb ui                      Open the wiki browser (.thoughtbase/wiki/browse.html).
  tb version | tb help

MCP server:
  thoughtbase-mcp            stdio MCP server exposing read_wiki / list_wiki /
                             search_wiki. Add to Claude Code with:
                               claude mcp add thoughtbase thoughtbase-mcp

Environment:
  TB_VAULT_ROOT              Override vault discovery for ask/search/read/status.
`);
}

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | true> } {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[k] = next;
        i++;
      } else {
        flags[k] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

async function cmdBuild(args: string[]): Promise<void> {
  const { positional, flags } = parseFlags(args);
  const sourceDir = resolve(positional[0] ?? process.cwd());
  if (!existsSync(sourceDir)) {
    throw new Error(`source directory not found: ${sourceDir}`);
  }
  const vaultRoot = vaultForSource(sourceDir);
  const indexEverything = flags["index-everything"] === true;
  const includeCode = flags["include-code"] === true;
  const skipGraph = flags["no-graph"] === true;

  // Compose providers: GLM for tier-1 JSON work if GLM_API_KEY is set,
  // Claude for authoring / Ask in all cases. Falls back to all-Claude when
  // no GLM key is present, preserving legacy behaviour.
  const claude = new ClaudeCliProvider({ vaultRoot });
  const glmKey = process.env.GLM_API_KEY;
  let provider: LLMProvider;
  let ingestBackendLabel: string;
  if (glmKey) {
    const model = process.env.GLM_MODEL ?? "glm-4.7";
    const glm = new GlmProvider({
      apiKey: glmKey,
      baseURL: process.env.GLM_BASE_URL ?? "https://open.bigmodel.cn/api/paas/v4",
      model,
    });
    provider = new CompositeProvider({ tier1: glm, tier2: claude });
    ingestBackendLabel = `GLM (${model})`;
  } else {
    provider = claude;
    ingestBackendLabel = "Claude (set GLM_API_KEY to offload tier-1)";
  }

  const doclingOn = await isDoclingAvailable();
  const parserLabel = doclingOn ? "docling + lightweight" : "lightweight";

  process.stderr.write(
    `building wiki for ${sourceDir}\n` +
      `  → vault:     ${vaultRoot}\n` +
      `  → ingest:    ${ingestBackendLabel}\n` +
      `  → authoring: Claude (claude -p)\n` +
      `  → parser:    ${parserLabel}\n` +
      (envSource.path && envSource.loaded.length > 0
        ? `  → env:       loaded ${envSource.loaded.length} var(s) from ${envSource.path}\n`
        : "") +
      "\n",
  );

  const runner = new BuildRunner();
  const spinner = new Spinner();
  process.on("SIGINT", () => {
    spinner.stop();
    process.exit(130);
  });

  const start = Date.now();
  let result;
  try {
    result = await runner.run({
      sourceDir,
      vaultRoot,
      provider,
      indexEverything,
      includeCode,
      onProgress: (e) => printBuildEvent(e, spinner),
    });
  } catch (err) {
    spinner.stop();
    if (err instanceof GlmQuotaError) {
      process.stderr.write(
        `\nGLM quota exhausted — aborting build.\n  ${err.message}\n\n` +
          `Quick fix: comment out GLM_API_KEY in your .env to fall back to Claude for ingestion:\n` +
          `  sed -i '' 's/^GLM_API_KEY=/# GLM_API_KEY=/' "${envSource.path ?? sourceDir + "/.env"}"\n` +
          `  tb build\n\n` +
          `Or top up at https://bigmodel.cn / your z.ai dashboard, then re-run.\n` +
          `Already-ingested files are persisted; the rebuild will pick up where this run stopped.\n`,
      );
      process.exitCode = 1;
      return;
    }
    throw err;
  }
  spinner.stop();
  const secs = ((Date.now() - start) / 1000).toFixed(1);

  process.stderr.write(
    `\ndone in ${secs}s — ingested ${result.ingested}, skipped ${result.skipped}, failed ${result.failed}, pages ${result.pagesAuthored}, topics ${result.topicsAuthored}\n`,
  );

  // Auto-run graphify unless --no-graph. Missing binary is a warning, not an error.
  // We run even on no-op rebuilds so the graph picks up a newly-installed
  // graphify, or recovers from a previous failed graph pass. Only skip if
  // the wiki has no concept pages yet (nothing to graph).
  const conceptsDir = `${vaultRoot}/wiki/concepts`;
  const hasConcepts =
    existsSync(conceptsDir) &&
    (await import("node:fs/promises")).readdir(conceptsDir).then((xs) => xs.some((x) => x.endsWith(".md")));
  if (!skipGraph && (await hasConcepts)) {
    process.stderr.write(`\nrunning graphify against ${vaultRoot}/wiki\n`);
    // Silence claude's own print-mode output so the spinner owns the screen.
    // Graphify writes artifacts we can detect afterwards.
    spinner.start(GRAPHIFY_PHRASES);
    const graph = await runGraphify({
      wikiDir: `${vaultRoot}/wiki`,
      inheritStdio: false,
    });
    spinner.stop();
    if (graph.ok) {
      // Expose vis.js network on window so browse.html can re-fit it after
      // iframe resize. Silently no-ops if graphify changes its declaration.
      await patchGraphifyHtml(`${graph.outputDir}/graph.html`).catch(() => undefined);
      process.stderr.write(`\ngraph ready at ${graph.outputDir}/graph.html\n`);
    } else if (graph.reason === "not-installed") {
      process.stderr.write(`\n  ${graphifyInstallHint(graph.missing)}\n`);
    } else if (graph.reason === "no-output") {
      process.stderr.write(`\n${graph.message}\n`);
    } else {
      process.stderr.write(
        `\ngraphify exited with code ${graph.exitCode ?? "?"}${graph.stderr ? `: ${graph.stderr}` : ""}\n`,
      );
    }
  }

  if (result.failed > 0) process.exitCode = 1;
}

function printBuildEvent(e: BuildEvent, spinner: Spinner): void {
  switch (e.kind) {
    case "start":
      process.stderr.write(`scanning... ${e.totalFiles} file(s) to consider\n\n`);
      spinner.start(BUILD_PHRASES);
      break;
    case "skip":
      if (e.reason !== "unchanged") {
        spinner.printAbove(`  skip   ${shorten(e.path)}  (${e.reason})`);
      }
      break;
    case "ingest":
      spinner.printAbove(
        `  ingest ${shorten(e.path)}  (${e.entities} entities, ${e.chunks} chunk${e.chunks === 1 ? "" : "s"})`,
      );
      break;
    case "ingest-failed":
      spinner.printAbove(`  FAIL   ${shorten(e.path)}  ${e.error}`);
      break;
    case "page":
      spinner.printAbove(`  page   ${e.title}  → ${shorten(e.path)}`);
      break;
    case "page-failed":
      spinner.printAbove(`  FAIL   page "${e.title}": ${e.error}`);
      break;
    case "topic":
      spinner.printAbove(`  topic  ${e.tag}  → ${shorten(e.path)}`);
      break;
    case "topic-failed":
      spinner.printAbove(`  FAIL   topic "${e.tag}": ${e.error}`);
      break;
    case "index":
      spinner.printAbove(`  index  ${shorten(e.directory)}`);
      break;
    case "browse":
      spinner.printAbove(`  browse ${shorten(e.path)}`);
      break;
    case "browse-failed":
      spinner.printAbove(`  FAIL   browse.html: ${e.error}`);
      break;
    case "done":
      break;
  }
}

function shorten(p: string): string {
  const cwd = process.cwd() + "/";
  return p.startsWith(cwd) ? p.slice(cwd.length) : p;
}

async function cmdAsk(args: string[]): Promise<void> {
  const { positional } = parseFlags(args);
  const question = positional.join(" ").trim();
  if (!question) {
    throw new Error("tb ask: question required");
  }
  const vaultRoot = resolveVault();
  const provider = new ClaudeCliProvider({ vaultRoot });
  const result = await provider.answerQuestion(question, { kind: "all" });
  process.stdout.write(result.markdown.trim() + "\n");
  process.stderr.write(`\n[saved to ${result.savedPath}]\n`);
}

async function cmdSearch(args: string[]): Promise<void> {
  const { positional, flags } = parseFlags(args);
  const query = positional.join(" ").trim();
  if (!query) throw new Error("tb search: query required");
  const vaultRoot = resolveVault();
  const maxHits = typeof flags.limit === "string" ? Number(flags.limit) : 50;
  const hits = await searchVault(vaultRoot, query, { maxHits });
  if (hits.length === 0) {
    process.stdout.write(`no matches for "${query}"\n`);
    return;
  }
  for (const h of hits) {
    process.stdout.write(`${h.path}:${h.line}  ${h.snippet}\n`);
  }
}

async function cmdRead(args: string[]): Promise<void> {
  const { positional } = parseFlags(args);
  const path = positional[0];
  if (!path) throw new Error("tb read: path required");
  const vaultRoot = resolveVault();
  const abs = resolveInsideVault(vaultRoot, path);
  const text = await readFile(abs, "utf8");
  process.stdout.write(text.endsWith("\n") ? text : text + "\n");
}

async function cmdProviders(_args: string[]): Promise<void> {
  // Read-only inspection — no provider construction beyond what we need
  // to produce display labels. Same routing logic as cmdBuild so the user
  // sees exactly what a future `tb build` would do.
  const glmKey = process.env.GLM_API_KEY;
  const glmModel = process.env.GLM_MODEL ?? "glm-4.7";
  const glmBaseURL = process.env.GLM_BASE_URL ?? "https://open.bigmodel.cn/api/paas/v4";

  const ingestLabel = glmKey
    ? `GLM (${glmModel})`
    : "Claude (set GLM_API_KEY to offload tier-1)";
  const authoringLabel = "Claude (claude -p)";

  const doclingOn = await isDoclingAvailable();
  const parserLabel = doclingOn
    ? "docling + lightweight (docling detected)"
    : "lightweight (install `docling` for structure-aware PDF/DOCX)";

  // env source — either ".env" (loaded) or "shell only".
  const envHint =
    envSource.path && envSource.loaded.length > 0
      ? `${envSource.loaded.length} var(s) loaded from ${envSource.path}`
      : "shell env only (no .env loaded)";

  // Mask the API key — show the last 4 chars only. Anything else is leaky.
  const mask = (v: string | undefined): string =>
    v === undefined
      ? "unset"
      : `set (last 4: ${v.slice(-4)})`;

  process.stdout.write(
    `ingest:    ${ingestLabel}\n` +
      `authoring: ${authoringLabel}\n` +
      `parser:    ${parserLabel}\n` +
      `\n` +
      `env: ${envHint}\n` +
      `  GLM_API_KEY    ${mask(process.env.GLM_API_KEY)}\n` +
      `  GLM_MODEL      ${process.env.GLM_MODEL ?? `(default: ${glmModel})`}\n` +
      `  GLM_BASE_URL   ${process.env.GLM_BASE_URL ?? `(default: ${glmBaseURL})`}\n` +
      `  TB_VAULT_ROOT  ${process.env.TB_VAULT_ROOT ?? "unset"}\n`,
  );
}

async function cmdUi(_args: string[]): Promise<void> {
  // Open the static browse.html generated by the last `tb build`. We don't
  // re-run the build here — that would surprise the user and cost LLM calls.
  // If the file is missing, point them at `tb build`.
  const vaultRoot = resolveVault();
  const browsePath = `${vaultRoot}/wiki/browse.html`;
  if (!existsSync(browsePath)) {
    throw new Error(
      `tb ui: ${browsePath} not found. Run \`tb build\` in the source folder first.`,
    );
  }
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  const { spawn } = await import("node:child_process");
  const child = spawn(opener, [browsePath], { stdio: "ignore", detached: true });
  child.on("error", (err) => {
    process.stderr.write(
      `tb ui: failed to launch ${opener} (${err.message}). Open this file manually:\n  ${browsePath}\n`,
    );
  });
  child.unref();
  process.stdout.write(`opening ${browsePath}\n`);
}

async function cmdStatus(_args: string[]): Promise<void> {
  const vaultRoot = resolveVault();
  const paths = vaultPaths(vaultRoot);
  const hashStore = await HashStore.open(paths.hashesJson);
  const entityStore = await FileEntityStore.open(paths.entitiesJson);
  const failed = new FailedJobsLog(paths.failedJsonl);
  const persons = (await entityStore.allOfType("person")).length;
  const concepts = (await entityStore.allOfType("concept")).length;
  const works = (await entityStore.allOfType("work")).length;
  const failures = await failed.count();

  process.stdout.write(
    `vault:     ${vaultRoot}\n` +
      `files:     ${hashStore.size()} tracked\n` +
      `entities:  ${persons} persons, ${concepts} concepts, ${works} works\n` +
      `failures:  ${failures}\n`,
  );
}

function resolveVault(): string {
  if (process.env.TB_VAULT_ROOT) return resolve(process.env.TB_VAULT_ROOT);
  const found = discoverVault();
  if (!found) {
    throw new Error(
      `no .thoughtbase/ vault found from ${process.cwd()}. Run \`tb build\` here first, ` +
        `or set TB_VAULT_ROOT=/path/to/.thoughtbase`,
    );
  }
  return found;
}

void main();
// Suppress unused-import warning without bundling it in:
void join;
