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
import { searchVault } from "../mcp/search.js";
import { resolveInsideVault } from "../mcp/sandbox.js";
import { HashStore } from "../core/state/hash-store.js";
import { FailedJobsLog } from "../core/state/failed-jobs.js";
import { FileEntityStore } from "../core/entities/file-store.js";
import { vaultPaths } from "../core/state/paths.js";
import { discoverVault, vaultForSource } from "../core/state/vault.js";
import { runGraphify, graphifyInstallHint } from "./graphify.js";
import { Spinner, BUILD_PHRASES, GRAPHIFY_PHRASES } from "./spinner.js";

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
      case "version":
      case "--version":
      case "-v":
        console.log("thoughtbase cli v0.0.1");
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
  tb ask <question>          Ask your vault. Markdown to stdout; save path to stderr.
  tb search <query>          Full-text search the wiki.
  tb read <vault-path>       Print a file from .thoughtbase/wiki/ (sandboxed).
  tb status                  Stats for the nearest .thoughtbase/ above cwd.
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
  const skipGraph = flags["no-graph"] === true;

  process.stderr.write(`building wiki for ${sourceDir}\n  → vault: ${vaultRoot}\n\n`);

  const provider = new ClaudeCliProvider({ vaultRoot });
  const runner = new BuildRunner();
  const spinner = new Spinner();
  process.on("SIGINT", () => {
    spinner.stop();
    process.exit(130);
  });

  const start = Date.now();
  const result = await runner.run({
    sourceDir,
    vaultRoot,
    provider,
    indexEverything,
    onProgress: (e) => printBuildEvent(e, spinner),
  });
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
