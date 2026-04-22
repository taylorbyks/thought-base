# ThoughtBase

Build per-project wikis with Claude Code, then query them back through it.

Two products, one repo:

- **`tb`** — a CLI that turns any folder of markdown / PDFs / docx into a structured wiki under `<folder>/.thoughtbase/`. Claude Code does the extraction and page authoring; the CLI orchestrates.
- **`thoughtbase-mcp`** — an MCP server that exposes the wiki to any MCP client (Claude Code, Cursor, custom agents) with three read tools: `read_wiki`, `list_wiki`, `search_wiki`.

Design rationale in [`DECISIONS.md`](./DECISIONS.md). The split happened here — CLI + MCP replaces the former Electron + daemon shape.

---

## Prerequisites

- **Node.js ≥ 20** (developed on 24).
- **macOS or Linux** (Windows untested).
- **Claude CLI on `$PATH`** — `claude -p` is the only LLM backend. Install from [claude.com/claude-code](https://claude.com/claude-code). ThoughtBase shells out to it; there is no API key to configure.

That's it. No SQLite to rebuild, no Electron runtime, no Python dependency.

---

## Quick start

One command. Installs `tb`, the `thoughtbase-mcp` server, graphify, and wires the MCP into Claude Code:

```bash
curl -fsSL https://raw.githubusercontent.com/<user>/thoughtbase/main/install.sh | sh
```

(Until the repo has a canonical URL, clone locally and run `THOUGHTBASE_REPO=/path/to/thoughtbase sh install.sh`.)

The installer:

- Clones ThoughtBase to `~/.local/share/thoughtbase`.
- Symlinks `tb` + `thoughtbase-mcp` into `~/.local/bin`.
- Installs graphify via `uv` or `pipx` and runs `graphify install` (skipped if neither is present).
- Registers the MCP with Claude Code: `claude mcp add thoughtbase thoughtbase-mcp` (skipped if `claude` isn't on PATH yet).
- Re-running updates in place (git-pull + reinstall). Idempotent.

Then:

```bash
cd ~/notes
tb build                                      # writes .thoughtbase/wiki/ + auto-runs graphify
tb ask "what did Popper think about inductivism?"
tb search "falsifiability"
```

Inside any Claude Code session under a vault, three tools appear: `read_wiki`, `list_wiki`, `search_wiki`.

### Uninstall

```bash
rm -rf ~/.local/share/thoughtbase ~/.local/bin/tb ~/.local/bin/thoughtbase-mcp
claude mcp remove thoughtbase 2>/dev/null || true
```

Your vaults (`<folder>/.thoughtbase/`) are untouched — the installer owns only its own artifacts.

### Install from source (contributors)

```bash
git clone <repo> thoughtbase && cd thoughtbase
npm install
npm link
```

---

## CLI reference

```
tb build [path]            Build the wiki for <path> (default: cwd).
                           Creates <path>/.thoughtbase/ and populates wiki/.
                           Incremental: unchanged files skip via content hash.
                           --index-everything disables the extension whitelist.

tb ask <question>          Ask your vault. Markdown to stdout; save path to stderr.
                           Every answer is also saved to .thoughtbase/generated/qa/.

tb search <query>          Full-text substring search over the wiki.
                           --limit N (default 50) caps hits.

tb read <vault-path>       Print a file from .thoughtbase/wiki/ (sandboxed).

tb status                  Stats for the nearest .thoughtbase/ above cwd.
                           files tracked, entity counts, failure count.

tb version | tb help
```

Environment:

- `TB_VAULT_ROOT` — override vault discovery for `ask` / `search` / `read` / `status`. (Always resolved absolutely.)

---

## What ends up in `.thoughtbase/`

```
.thoughtbase/
  wiki/
    index.md                        # top-level TOC, regenerated on each build
    concepts/
      index.md                      # per-directory TOC
      karl-popper.md                # one concept page per triggered entity
      falsifiability.md
    topics/                         # one topic page per tag shared by ≥2 concepts
      philosophy-of-science.md      # cross-links Popper + Falsifiability, etc.
  generated/
    qa/
      2026-04-19-what-did-popper-think-about.md
  state/
    hashes.json                     # sourcePath → sha256 (incremental skip)
    entities.json                   # registry + mention log
    failed.jsonl                    # append-only per-run failures
    settings.json                   # optional overrides
```

Safe to `rm -rf .thoughtbase/` for a clean rebuild. Safe to commit to git, or to gitignore — the wiki is always reproducible from your source files.

---

## How `tb build` works

1. **Walk** the source dir. Skip anything under `.thoughtbase/`.
2. **Filter** each file through the whitelist (md / txt / pdf / docx / html / org / rtf / epub) and the 10MB size cap. `--index-everything` disables the whitelist but not the cap.
3. **Hash** the file. If the hash matches `state/hashes.json`, skip the LLM work entirely.
4. **Parse** via `LightweightParser` — native TS, handles md / txt / html (turndown) / pdf (`pdf-parse` v2) / docx (`mammoth`).
5. **Extract** via one `claude -p` call per file — JSON back with `entities`, `summary`, `tags`, and an `isPrimarySubject` flag per entity. Files over ~150k tokens fall back to structure-aware chunking.
6. **Canonicalize + reconcile** — lowercase/honorific-strip/token-sort → exact match → fuzzy Levenshtein 0.85 → Claude arbitration for the grey zone.
7. **Page authoring** fires per-entity using the trigger rules from the old §5.2 step 6: authoritative (primary subject in any file) or threshold (≥3 distinct files).
8. **Topic pages.** Tags recorded during extraction roll up into `wiki/topics/<tag>.md` whenever ≥2 concepts-with-pages share the tag. Each topic is an LLM-authored synthesis with backlinks to the concepts.
9. **Index updates** rewrite `wiki/concepts/index.md`, `wiki/topics/index.md`, and `wiki/index.md`.
9. **Failures** roll to `state/failed.jsonl` after 3 retries with 1s/4s/15s backoff. The next `tb build` can resurface them.

Re-running `tb build` is cheap — only changed files hit the LLM.

---

## MCP server

`thoughtbase-mcp` speaks the Model Context Protocol over stdio. It auto-discovers the vault by walking up from its cwd looking for `.thoughtbase/` — same intuition as git's `.git`.

Tools:

| Tool | What it does |
|---|---|
| `read_wiki(path)` | Read a file from the vault. Rejects paths that resolve outside. |
| `list_wiki(path)` | Directory listing. Defaults to `wiki`. |
| `search_wiki(query, max_hits?)` | Case-insensitive substring search with line-level snippets. |

Register once in Claude Code:

```bash
claude mcp add thoughtbase thoughtbase-mcp
```

…and every session that opens inside (or under) a folder with a `.thoughtbase/` gets these tools without any further config.

For other clients, use stdio with command `thoughtbase-mcp` and no args.

---

## Visualizing the wiki with graphify

`tb build` auto-runs [graphify](https://graphify.net) against the wiki after every successful build. You get `graph.html` + `GRAPH_REPORT.md` + `graph.json` at `.thoughtbase/wiki/graphify-out/` without a second command.

**Install graphify** (once, globally):

```bash
uv tool install graphifyy   # or: pipx install graphifyy
graphify install            # wires `/graphify` into Claude Code
```

If graphify isn't on `$PATH` when `tb build` finishes, the build still succeeds — you just get a one-line hint pointing at the install command. Skip the graph step for a particular run with `tb build --no-graph`.

**What lands at `.thoughtbase/wiki/graphify-out/`:**

- **`graph.html`** — interactive vis.js graph. Drag nodes, zoom, click to inspect, filter by relation type, see Leiden-detected communities as colored clusters.
- **`GRAPH_REPORT.md`** — god nodes, surprising connections, suggested questions. Claude Code reads this automatically once `graphify install` has been run.
- **`graph.json`** — the raw graph, used by `/graphify query`, `/graphify path`, `/graphify explain`.

Graphify caches by SHA256, so re-runs after incremental `tb build`s only touch pages whose bodies changed — matches ThoughtBase's own hash-skip.

**Optional `.gitignore`** if you commit the wiki:

```
.thoughtbase/wiki/graphify-out/cache/
.thoughtbase/wiki/graphify-out/manifest.json
```

**Cost note:** graphify runs its own Claude passes on top of `tb build`'s. If you're iterating quickly and don't need the graph, `tb build --no-graph` halves the wall-clock time.

---

## Development

```bash
npm test                # full Vitest suite (~0.5s)
npm run typecheck       # tsc --noEmit
```

74 tests across 19 files. The suite is fully offline — no API keys, no network. The CLI/MCP themselves use `claude -p` at runtime, but tests stub the provider.

Layout:

```
src/
  core/
    chunking/     # fallback chunker for >150k-token files
    cost/         # folder scanner + cost estimator
    entities/     # canonicalize, reconcile, in-memory + file-backed stores
    fs/           # content hashing + whitelist/size filter
    llm/          # LLMProvider interface + ClaudeCliProvider (single backend now)
    pages/        # trigger rules, wiki page writer, index updater
    parsing/      # DocumentParser + LightweightParser
    pipeline/     # IngestService (per-file) + BuildRunner (orchestrator)
    retry/        # withRetry (1s/4s/15s backoff)
    state/        # JSON-file state: hashes, failed-jobs, settings, vault paths
  mcp/
    server.ts     # the three-tool stdio server
    sandbox.ts    # path sandboxing helper
    search.ts     # full-text grep
    index.ts      # bin entrypoint
  cli/
    index.ts      # tb bin entrypoint
bin/
  tb              # CLI launcher (shells to tsx)
  thoughtbase-mcp # MCP launcher (shells to tsx)
```

---

## Known gaps

- **Per-file LLM cost.** A 300-file corpus with cold `claude -p` starts is minutes of wall time. Parallelism is a future add.
- **Entity merging across rebuilds.** The registry dedupes within a project. Cross-project linking is out of scope.
- **Non-text PDFs.** Scanned PDFs produce no text with the default parser. A Docling integration is sketched in `DECISIONS.md` §5.5 but not wired.
- **Deep-pass Opus health checks** — not implemented; `claude -p` handles all tiers.
