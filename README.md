# ThoughtBase

ThoughtBase turns a folder of notes and documents into a local wiki that Claude Code and other MCP clients can read.

It gives you two commands:

- `tb` builds, searches, and asks questions against a per-project wiki.
- `thoughtbase-mcp` exposes that wiki over stdio MCP with `read_wiki`, `list_wiki`, and `search_wiki`.

The wiki lives inside your project at `.thoughtbase/`. You can commit it, ignore it, delete it, or rebuild it from the source files.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/taylorbyks/thought-base/main/install.sh | sh
```

The installer downloads a self-contained binary for your platform (macOS arm64/x64, Linux x64/arm64), drops `tb` and `thoughtbase-mcp` into `~/.local/bin`, and registers the MCP with Claude Code.

**No Node.js, no npm, no git, no Homebrew required** — the binary bundles its runtime. Re-running the installer fetches the latest release.

If `~/.local/bin` is not on your `PATH`, add this to your shell rc:

```sh
export PATH="$HOME/.local/bin:$PATH"
```

### Requirements

- macOS (arm64 or x86_64) or Linux (x86_64 or aarch64).
- **Claude Code CLI** on `PATH` for `tb build` and `tb ask`. Install from [claude.com/claude-code](https://claude.com/claude-code).
- *(Optional)* `uv` or `pipx` for Graphify graph visualization. Skipped automatically if missing.

ThoughtBase shells out to `claude -p`; it does not use an Anthropic API key directly.

### Install from source (contributors)

```sh
git clone https://github.com/taylorbyks/thought-base.git && cd thought-base
npm install
npm link
```

Or build a binary locally:

```sh
npm run build:release:local      # → dist/darwin-arm64/{tb,thoughtbase-mcp}
```

## Quick Start

```sh
cd ~/notes
tb build
tb search "falsifiability"
tb ask "what does this vault say about Popper?"
```

`tb build` creates `.thoughtbase/wiki/`, then runs Graphify if it is installed. In Claude Code, open any folder inside that vault and use the MCP tools to read or search the generated wiki.

## Commands

```text
tb build [path]            Build or refresh the wiki for a folder.
                           Defaults to the current directory.
                           Skips unchanged files by content hash.

  --no-graph               Skip Graphify after the build.
  --index-everything       Disable the extension whitelist.

tb ask <question>          Ask a question against the nearest vault.
                           Prints markdown and saves the answer under
                           .thoughtbase/generated/qa/.

tb search <query>          Search wiki pages with line-level snippets.
  --limit N                Maximum hits, default 50.

tb read <wiki-path>        Print a file from .thoughtbase/wiki/.

tb status                  Show tracked files, entity counts, and failures.

tb version
tb help
```

Set `TB_VAULT_ROOT=/path/to/.thoughtbase` to point `ask`, `search`, `read`, or `status` at a specific vault instead of walking up from the current directory.

### Providers and parsers

`tb build` prints its chosen backends at startup:

```text
→ ingest:    GLM (glm-4.7)     (or "Claude" if GLM_API_KEY is unset)
→ authoring: claude
→ parser:    docling + lightweight   (or "lightweight" on its own)
```

| Variable | Effect |
| --- | --- |
| `GLM_API_KEY` | When set, Tier 1 extraction (entities, summaries, tags) runs on GLM via Z.AI's OpenAI-compatible endpoint. Authoring and Ask still use Claude. |
| `GLM_MODEL` | Override the GLM model. Default `glm-4.7` (cheap, fast, on most plans). Set `glm-5.1` for Z.AI's flagship if you have a 5.1 resource pack; `glm-4.6` is also supported. |
| `GLM_BASE_URL` | Override the GLM endpoint. Default `https://open.bigmodel.cn/api/paas/v4`. |

`docling` is auto-detected at build time; if `docling --version` works, the parser chain uses it first for PDFs, DOCX, HTML, and EPUB, falling back to the bundled lightweight parser on any error. Install it with `uv tool install docling` (or the `pipx` equivalent).

`tb` auto-loads a `.env` file from the current directory at startup, so dropping `GLM_API_KEY=...` (and friends) into `<source-dir>/.env` is enough — no `export` required. Shell env always wins over `.env`. To inspect what's actually wired without running a build:

```sh
tb providers
# →  ingest:    GLM (glm-5.1)
#    authoring: Claude (claude -p)
#    parser:    docling + lightweight (docling detected)
#    env:       3 var(s) loaded from /path/.env
#    GLM_API_KEY    set (last 4: jDtj)
#    GLM_MODEL      glm-5.1
#    ...
```

## What It Builds

```text
.thoughtbase/
  wiki/
    index.md
    concepts/
      index.md
      karl-popper.md
      falsifiability.md
    topics/
      index.md
      philosophy-of-science.md
    graphify-out/
      graph.html
      GRAPH_REPORT.md
      graph.json
  generated/
    qa/
      2026-04-19-what-does-this-vault-say.md
  state/
    hashes.json
    entities.json
    failed.jsonl
    settings.json
```

The `wiki/` directory is the readable output. The `state/` directory is used for incremental rebuilds and entity reconciliation.

## Supported Inputs

By default, `tb build` indexes common text-like document formats:

- Markdown and plain text.
- HTML.
- PDF.
- DOCX.
- Org, RTF, and EPUB files.

Files under `.thoughtbase/` are skipped. Files larger than the size cap are skipped. Use `--index-everything` when you want ThoughtBase to try every file extension while keeping the same safety checks.

## MCP

`thoughtbase-mcp` is a stdio MCP server. It discovers the nearest `.thoughtbase/` by walking up from its working directory.

Register it with Claude Code:

```sh
claude mcp add thoughtbase thoughtbase-mcp
```

Tools:

| Tool | Purpose |
| --- | --- |
| `read_wiki(path)` | Read a wiki file while rejecting paths outside the vault. |
| `list_wiki(path)` | List wiki directories, defaulting to `wiki`. |
| `search_wiki(query, max_hits?)` | Search wiki pages with line snippets. |

For other MCP clients, configure a stdio server with command `thoughtbase-mcp` and no arguments.

## Graphify

After a successful build, ThoughtBase runs Graphify against `.thoughtbase/wiki/` when the `graphify` command is available. Graphify writes:

- `graph.html`, an interactive graph.
- `GRAPH_REPORT.md`, a short graph analysis report.
- `graph.json`, the raw graph data.

Install it manually when needed:

```sh
uv tool install graphifyy
graphify install
```

or:

```sh
pipx install graphifyy
graphify install
```

Skip Graphify for a run with:

```sh
tb build --no-graph
```

## Browse the wiki

Every `tb build` writes a self-contained `<vault>/wiki/browse.html` you can double-click. It bundles all wiki page bodies inline (works offline, no server, copies to a thumb drive intact), with a sidebar of pages, a search box, a markdown-rendered reader, and the Graphify graph in an iframe on the right.

```sh
tb ui                # opens .thoughtbase/wiki/browse.html in your default browser
```

Layout:

```text
┌─────────────┬──────────────────────────┬──────────────────────────┐
│ search…     │ # Karl Popper            │ ┌─ Graph ─────────────┐ │
│             │                          │ │ (graphify iframe)    │ │
│ wiki/       │ Austrian-British         │ │                      │ │
│ concepts/   │ philosopher of science…  │ │   [vis.js graph]     │ │
│ topics/     │                          │ │                      │ │
└─────────────┴──────────────────────────┴──────────────────────────┘
```

`[[Wikilinks]]` resolve to other concept/topic pages via hash routing, so URLs stay stable. The graph pane collapses with the toggle button if you want a wider read.

## How Builds Work

1. Walk the source folder and skip `.thoughtbase/`.
2. Filter files by supported extension and size.
3. Hash each file and skip unchanged content.
4. Parse documents locally.
5. Ask Claude Code to extract entities, summaries, and tags.
6. Canonicalize and reconcile entities.
7. Write concept pages for primary subjects and recurring entities.
8. Write topic pages from tags shared across concept pages.
9. Rewrite wiki indexes.
10. Record failures in `.thoughtbase/state/failed.jsonl`.

Re-running `tb build` is incremental, so unchanged files avoid the LLM pass.

## Uninstall

```sh
rm -rf ~/.local/share/thoughtbase ~/.local/bin/tb ~/.local/bin/thoughtbase-mcp
claude mcp remove thoughtbase 2>/dev/null || true
```

This does not delete any project `.thoughtbase/` vaults.

## Development

```sh
npm install
npm test
npm run typecheck
```

Source layout:

```text
src/
  cli/       tb command and Graphify integration
  core/      parsing, hashing, entities, pages, state, pipeline
  mcp/       stdio MCP server, search, and path sandboxing
bin/         node launchers for tb and thoughtbase-mcp
```

For design notes and tradeoffs, see [DECISIONS.md](./DECISIONS.md).
