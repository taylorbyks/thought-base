# ThoughtBase — Architecture Decisions (v1)

A consolidated record of every architectural decision locked during the Q1–Q10 design review. This is the working spec for v1. Anything not listed here is out of scope until v1 ships.

---

## Product summary

ThoughtBase is a macOS background daemon that continuously compiles user-selected source folders into a structured, agent-readable markdown knowledge base. The user points ThoughtBase at folders containing PDFs, articles, notes, and other text sources; ThoughtBase incrementally builds a wiki of concept pages, per-file summaries, and cross-source entity links, all stored as plain markdown on disk.

**Product framing:** ThoughtBase is *filesystem substrate for AI agents* — the generated markdown is consumable not only by ThoughtBase's own Ask interface, but by any filesystem-aware tool (Claude Code, Cursor, other agents) that reads the user's files. A Claude Code user gets immediate value from ThoughtBase sidecars without ever opening the ThoughtBase UI.

---

## 1. Tech stack

- **Shell:** Electron (main process) + React (renderer) + TypeScript
- **Agent runtime:** `@anthropic-ai/claude-agent-sdk` for the Ask interface
- **File watcher:** `chokidar` (fsevents on macOS)
- **Storage:** SQLite via `better-sqlite3` (metadata, activity log, failed jobs, entity registry, sidecar manifest)
- **Markdown rendering (if wiki browser shipped):** `react-markdown` + `remark-gfm` + `rehype-highlight` + `rehype-katex`
- **Document parsing (lightweight, always bundled):** `pdf-parse` / `pdfjs-dist` for PDF, `turndown` for HTML, `mammoth` for DOCX, native `fs` for text/markdown
- **Document parsing (high-quality, optional):** [Docling](https://docling.ai/) — Python, `pip install docling`, auto-detected at daemon startup and used via CLI shell-out when available. Provides structure-aware PDF parsing with table preservation, formula → LaTeX extraction, reading-order detection for multi-column layouts, and OCR for scanned PDFs. Graceful fallback to the lightweight parsers when unavailable. See §5.5.
- **Text splitting (long docs only):** `langchain/text_splitter`, structure-aware with fallback
- **Fuzzy matching:** `fastest-levenshtein` for entity reconciliation
- **LLM HTTP clients:** direct `fetch` for Anthropic; `openai` package with `baseURL` override for GLM

**Explicitly not used in v1:** embeddings libraries, vector DBs, Obsidian integration, Node sidecar processes, Tauri, Swift native, Electron + Svelte, local LLM runtimes.

---

## 2. Architecture overview

ThoughtBase is a background daemon that watches user-selected source folders, converts new files to markdown in `vault/raw/`, and incrementally compiles a wiki under `vault/wiki/` using GLM for bulk extraction and Claude Sonnet for page authoring and `index.md` maintenance. The vault lives at `~/KnowledgeOS/` by default. An Ask agent, built on the Claude Agent SDK with filesystem tools (POC: shelled-out `claude -p` against the vault), answers questions by reading `index.md` files, navigating to relevant pages, and saving answers to `vault/generated/`. A small Electron + React app provides onboarding, settings, a dry-run cost preview, and a failed-files list. Embeddings, vector DB, and chunking-for-retrieval are out of scope for v1.

---

## 3. Data model

### 3.1 Canonical vault

All authoritative knowledge lives at `~/KnowledgeOS/` (default, relocatable in settings):

```
~/KnowledgeOS/
  raw/
    index.md                   # inventory of all raw sources, one-line summaries
    articles/
    pdfs/
    repos/
  wiki/
    index.md                   # top-level TOC across concepts/topics/generated
    concepts/
      index.md                 # concept list + one-liners + backlinks
      falsifiability.md
      karl-popper.md
    topics/
      index.md
    generated/
      index.md                 # Ask outputs by date + topic
      qa/                      # question-answer markdown files
      slides/                  # Marp slides (phase 2)
      charts/                  # matplotlib outputs (phase 2)
  system/
    thoughtbase.db             # SQLite (metadata, activity log, failed jobs, entities, sidecar manifest)
```

**Source-of-truth rule:** every piece of content has exactly one canonical home in `vault/`. Sidecars are mirrors, not originals.

### 3.2 Source folders (watched, read-only)

Users add arbitrary folders to the watch list. ThoughtBase has **read-only access** to watched sources and never mutates files inside them — with one exception (the `.thoughtbase/` sidecar subdirectory, below).

- **File identity is content hash, not path.** Rename/move is a free no-op.
- **Source folder identity is a stable ID.** Renaming/moving a watched folder updates the path in one DB row; nothing downstream breaks.

### 3.3 Sidecars (default-on, per-folder opt-out)

When a user adds a watched source folder, ThoughtBase creates a `.thoughtbase/` subdirectory inside it containing per-file markdown sidecars mirroring canonical wiki summaries. Purpose: any filesystem-aware AI agent (Claude Code, Cursor, custom scripts) reading the source folder gets rich contextual knowledge inline, without needing to know the ThoughtBase vault exists.

**Layout:**

```
~/Books/
  fiction/
    borges-ficciones.epub
  sapiens.pdf
  .thoughtbase/                # hidden, dot-prefixed
    _index.md                  # folder-scoped TOC
    sapiens.md                 # sidecar for sapiens.pdf
    fiction/
      borges-ficciones.md      # preserves source folder structure
```

**Sidecar file format:**

```markdown
---
generated_by: thoughtbase
schema_version: 1
source_file: sapiens.pdf
source_hash: a3f9e21bc...
generated_at: 2026-04-12T14:22:00Z
canonical_page: ~/KnowledgeOS/vault/wiki/concepts/sapiens.md
source_folders: ["~/Books"]
key_concepts:
  - name: Cognitive Revolution
    canonical: ~/KnowledgeOS/vault/wiki/concepts/cognitive-revolution.md
  - name: Agricultural Revolution
    canonical: ~/KnowledgeOS/vault/wiki/concepts/agricultural-revolution.md
key_entities:
  - Yuval Noah Harari (author)
  - Homo sapiens
safe_to_delete: true
---

# Sapiens: A Brief History of Humankind

One-paragraph summary...

## Key Arguments
- ...

## Related
- [[Cognitive Revolution]]
- [[Agricultural Revolution]]
```

**Seven safety invariants (all non-negotiable):**

1. **Containment.** All sidecars live under `.thoughtbase/`. One folder to `rm -rf` for full cleanup. Never loose files at the source root.
2. **Write-only inside `.thoughtbase/`.** Unit-tested invariant: any code path that could write outside `.thoughtbase/` in a watched source folder is a programming error and throws.
3. **Provenance frontmatter.** Every sidecar carries the frontmatter above, so a user finding it five years later knows what it is and that deletion is safe.
4. **SQLite manifest.** The `sidecar_files` table records every created sidecar (path, source_folder_id, source_hash, created_at). Uninstall removes every row's file; a "Clean up sidecars" button in settings nukes them all without touching anything else.
5. **Transparent onboarding.** The "add folder" dialog explicitly shows the sidecar behavior before creation. Per-folder opt-out checkbox, default on.
6. **Proactive TCC explanation.** When adding a folder under `~/Documents`, `~/Desktop`, `~/Downloads`, or iCloud, surface the upcoming macOS permission dialog before it appears, with context.
7. **Git repos auto-gitignored.** If `.git/` is detected at the watched folder root, a one-click confirmation offers to append `.thoughtbase/` to the repo's `.gitignore` (creating it if absent). ThoughtBase never runs `git add` or `git commit` — it edits the file and leaves it to the user's normal workflow.

**`safe_to_delete: true` is a hard promise.** Nothing unique ever lives in a sidecar. Every sidecar can be deleted without data loss — it regenerates from `canonical_page` + source file on the next compilation pass.

---

## 4. LLM routing and model tiering

### 4.1 Three tiers

| Tier | Task | Model | Notes |
|---|---|---|---|
| 0 | parsing, chunking, fuzzy matching, hashing | local (no LLM) | free, synchronous |
| 1 | entity extraction, per-chunk summary, tagging (JSON schema only) | **GLM-4.6** | cheap bulk work; user has credits |
| 2 | wiki page authoring, merge decisions, Ask agent loop, `index.md` maintenance | **Claude Sonnet 4.6** | default brain |
| 3 | weekly deep-pass health check + cross-vault insight synthesis | **Claude Opus 4.6** | opt-in, budget-capped separately |

### 4.2 Split rule

> If the output is a JSON object matching a schema → Tier 1.
> If the output is prose or a structural decision → Tier 2.
> If it's "think about everything at once" → Tier 3, only when explicitly invoked.

### 4.3 LLMProvider abstraction

All LLM calls go through a **task-oriented** interface, never a model-oriented one. Each implementation owns its own prompts, retries, and output parsing.

```ts
interface LLMProvider {
  name: string;
  extractEntities(chunk: Chunk): Promise<EntityExtractionResult>;
  summarizeChunk(chunk: Chunk): Promise<Summary>;
  classifyTags(chunk: Chunk): Promise<Tags>;
  writeWikiPage(draft: PageDraft): Promise<string>;
  decideMerge(candidate: Entity, existing: Entity[]): Promise<MergeDecision>;
  answerQuestion(question: string, scope: VaultScope): Promise<AnswerFile>;
  updateIndex(directory: string): Promise<string>;
  deepInsight(vaultSnapshot: VaultSnapshot): Promise<Insight[]>;
}
```

Routing table maps each task to a provider; changing providers is one line per task:

```ts
const routing: Record<TaskName, LLMProvider> = {
  extractEntities: glm,
  summarizeChunk: glm,
  classifyTags: glm,
  writeWikiPage: claudeSonnet,
  decideMerge: claudeSonnet,
  answerQuestion: claudeSonnet,
  updateIndex: claudeSonnet,
  deepInsight: claudeOpus,
};
```

### 4.4 POC vs production providers

- **POC (personal dogfooding):** `ClaudeCliProvider` shells out to `claude -p` via the user's Claude Max subscription. Zero marginal cost. Used for Tier 2 tasks and the Ask agent loop during initial development.
- **Production:** `ClaudeApiProvider` calls Anthropic HTTP directly with `ANTHROPIC_API_KEY`. Same `LLMProvider` interface, different constructor. Swap is one line in the provider factory.
- **GLM:** always via `openai` npm package with `baseURL` override to Zhipu's OpenAI-compatible endpoint.

---

## 5. Background pipeline (compilation)

### 5.1 Ingestion

1. User selects source folder(s). **No background processing happens** until the user clicks "Start indexing" on the dry-run cost preview modal (see §9.1).
2. `chokidar` watches each source folder using fsevents.
3. On file event: compute content hash → if unchanged, no-op; if new or changed, enqueue.
4. **Per-file debouncing:** `Map<path, setTimeout>`, job fires 2 seconds after the last fsevent for that path. Hygiene for editor atomic-write (rename-and-replace fires 2–3 events per save).
5. **Whitelist filter:** `.md`, `.txt`, `.pdf`, `.docx`, `.rtf`, `.html`, `.epub`, `.org`. Hard-excluded: code files, images, audio, video, binaries, `node_modules`, `.git`, `venv`, `dist`, `build`, `Library`, dotfiles other than the whitelist extensions.
6. **Hard file-size cap:** 10 MB per file. Anything larger is logged as "skipped: too large" and not enqueued.
7. **User override:** the dry-run modal exposes an "index everything" toggle that disables the whitelist for that specific folder.

### 5.2 Processing pipeline (per file)

1. **Parse** → plain text + optional structure via the `DocumentParser` abstraction (Tier 0, no LLM). See §5.5 for the parser chain and Docling integration.
2. **Chunk** → structure-aware split only if the full text exceeds a single Tier 1 call: headings first, paragraph fallback, ~1500-token targets with 200-token overlap.
3. **Extract (Tier 1, GLM)** → JSON-schema call returning `{entities[], summary, tags}`. Entity records carry `{name, type, context_snippet, is_primary_subject}`, where `type ∈ {person, concept, technology, project, organization, work}`.
4. **Canonicalize entities** → lowercase, strip honorifics, normalize punctuation, token-sort (pure TS, no LLM).
5. **Reconcile against registry** (3 stages):
   - Exact canonical match → link.
   - Fuzzy match (token-sort ratio > 0.85 via `fastest-levenshtein`) → link.
   - Ambiguous grey zone → **Tier 2 Sonnet arbitration**: "is `Popper` in this context the same as existing entity `Karl Popper`?" Returns `{same: bool, confidence: 0-1, reasoning: string}`.
6. **Decide page trigger** (three triggers for concept page creation):
   - **Threshold:** entity has ≥3 distinct source files AND `is_primary_subject` flag → auto-create.
   - **Authoritative:** entity is the explicit subject of a source file → auto-create on first ingest.
   - **Lazy:** Ask interface references an entity with no page, or user clicks "expand into page" → create on demand.
7. **Author/update wiki page (Tier 2, Sonnet)** → reads existing page if any, rewrites with new content merged.
8. **Update `index.md` (Tier 2, Sonnet)** → dedicated job fired at the tail of any directory change. Rewrites the directory's TOC. This is what makes the no-RAG navigation pattern work.
9. **Write sidecar** → mirror the per-file summary to `<source>/.thoughtbase/<file>.md` (if sidecars enabled for that folder).

### 5.3 Idempotency

- File identity = content hash. Re-ingesting an unchanged file is a no-op at step 0.
- Entity registry deduplicates by canonical name + type. Same entity from 10 files → one record, 10 mentions.

### 5.4 Cascade on source change or delete

- **Edit detected (hash change):** tombstone old chunks, insert new chunks, recalc affected entity `mentions_count`, mark affected pages `stale`, enqueue Tier 2 rewrites.
- **Delete detected:** tombstone chunks, recalc entities, mark affected pages stale. Rewrite drops the deleted source's content from the page. If an entity drops to **zero live sources**, the page is moved to `vault/archive/` with a `deleted_reason` header.
- **Tombstone window:** 30 days. Hard-delete after. If a source reappears within the window (user restored from Trash, re-added the folder), archived pages are resurrected.
- **Rename/move detected:** no cascade. Content hash unchanged → path metadata updated → done.
- **Threshold-drop rule:** an entity dropping *below* the creation threshold (but still > 0) does **not** delete its page. The threshold governs creation, not survival.

### 5.5 Document parsing layer (DocumentParser)

The Tier 0 parse step goes through a `DocumentParser` abstraction with two implementations and a fallback chain. This lets ThoughtBase ship a pure-TS default install while opting motivated users into substantially better PDF/DOCX extraction via Docling.

```ts
interface DocumentParser {
  name: string;
  supports(filePath: string): boolean;
  parse(filePath: string): Promise<ParsedDocument>;
}
```

**Implementations:**

- **`LightweightParser`** — always bundled, pure TS. Uses `pdf-parse` / `pdfjs-dist` for PDF, `turndown` for HTML, `mammoth` for DOCX, and native `fs` for text/markdown. Sub-second per file. No external dependencies. Extracts text layer only — no table structure, no OCR, no formula parsing, reading order not preserved on multi-column PDFs.
- **`DoclingParser`** — optional, Python CLI shell-out. Detects `docling` in `PATH` at daemon startup. When available, invokes `docling <file> --to markdown` via `child_process` for PDF, DOCX, PPTX, HTML, XLSX, and image formats. Provides: tables preserved as markdown tables, formulas extracted to LaTeX, reading-order detection, OCR for scanned/image-only PDFs, header/footer exclusion.

**Parser chain (per file):**

1. If `DoclingParser` is registered AND `supports(file)` returns true → try `DoclingParser.parse(file)`. On success, use the result.
2. On `DoclingParser` failure (timeout, crash, subprocess error, unsupported edge case) → fall back to `LightweightParser.parse(file)`. Log the fallback event in the activity log with the error.
3. If `LightweightParser` also fails → the job enters the standard retry queue (§10.1).

**No data is ever lost to a parser choice.** The fallback chain guarantees every file gets at least the lightweight pass.

**Detection and status UI:**

- Daemon startup runs `docling --version` via `child_process`. Success → register `DoclingParser` as primary for its supported formats. Failure → silently skip; only `LightweightParser` is active.
- Settings screen shows status: `Docling detected: v2.x.x ✓` (with active format list) or `Docling not installed — [Install instructions]` with a copy-pasteable `pip install docling` command and a "Re-check" button.
- Changing Docling availability (user installs/removes) takes effect on the next daemon restart, not live.

**Performance considerations:**

- Docling is **slow** compared to `pdf-parse`: a 50-page structured PDF takes ~5–30 seconds vs sub-second for the lightweight path. A first-scan of a large corpus with Docling enabled can take minutes-to-hours of CPU work.
- Parser invocations run inside Node `worker_threads` with a pool of 2–4 parallel Docling subprocesses to use multiple cores.
- The parse step is cached by file content hash — re-ingesting an unchanged file never re-parses, regardless of which parser produced the cached result.
- The dry-run cost preview modal (§9.1) surfaces estimated parse time when Docling is active, so users can decide whether to wait or toggle it off for a faster initial scan.

**Default ships lean:** ThoughtBase's default install is pure-TS and does not include Docling. Users who care about PDF quality install it separately with `pip install docling`; ThoughtBase auto-detects on next launch. The bundled-Python upgrade path is a Phase 2 candidate (see §12).

**Why this is worth the abstraction:** PDF extraction quality is the entire pipeline's quality ceiling — every downstream stage (Tier 1 entity extraction, Tier 2 wiki authoring, Ask answers) inherits whatever the parser produced. For research-heavy knowledge bases (papers with tables, formulas, multi-column layouts, scanned sources), Docling's structured output produces materially better wiki pages and answers. The `DocumentParser` abstraction lets us ship this as a quality-tier opt-in without making Python a hard dependency.

---

## 6. Ask interface (Claude Agent SDK)

### 6.1 Tool interface

The Ask agent is a `@anthropic-ai/claude-agent-sdk` loop with a **bounded, vault-scoped** tool set:

- `read_file(path: string)` — read any file under `vault/`.
- `list_dir(path: string)` — list directory contents.
- `search_wiki(query: string, scope?: SourceFolderId)` — full-text grep over wiki pages, optionally filtered by source folder.
- `write_answer(filename: string, content: string)` — write to `vault/generated/qa/`.

All tools reject paths outside `vault/`. The agent has no shell access, no network access, no arbitrary filesystem write.

### 6.2 Scope filter

Every Ask query carries a scope: `"all sources"` or a specific watched source folder ID. The `search_wiki` and `list_dir` tools filter wiki pages by the `source_folders` field in page frontmatter — pages whose `source_folders` intersects the scope are visible.

### 6.3 Wiki page frontmatter

```yaml
---
title: Falsifiability
source_folders: ["~/Books", "~/Research"]
source_files: ["popper-logic-sci-discovery.pdf", "lakatos-methodology.pdf"]
mentions_count: 12
last_updated: 2026-04-12T10:14:00Z
---
```

Cross-source pages (drawing from multiple folders) are visible when any of their folders matches the current scope.

### 6.4 Output

Every Ask query produces one `.md` file in `vault/generated/qa/` named `<date>-<slug>.md`, with the question in frontmatter and the answer as markdown body. **No ephemeral chat, no in-app rendering.** The UI shows the saved path and an "Open" button that launches the file in the user's default `.md` handler.

### 6.5 Per-query hard cap

Every `answerQuestion` call is wrapped in a cost tracker. **Default hard cap: $0.50 per question.** On cap hit: agent stops, partial output is saved to the file, UI shows "Question exceeded budget, partial answer saved." User-configurable in settings.

---

## 7. UI scope

Two core screens, one optional stretch screen, plus a menubar. **No wiki browser as a core feature.** Users who want to browse the wiki open the vault in VS Code, Typora, or Finder.

### 7.1 Settings screen (core)

- Watched source folders: add / remove / per-folder sidecar toggle / indexing status / last scan time
- Vault location
- Budget caps (daily, monthly)
- Model routing (provider per tier, with "use defaults" preset)
- API keys (Anthropic, Zhipu/GLM) + POC toggle for `claude -p` subprocess mode
- Failed files tab (from `failed_jobs` table) with per-row Retry / Ignore buttons
- Pause/resume daemon button

### 7.2 Ask screen (core)

- Scope selector dropdown: `All sources` or a specific watched folder
- Single question input
- Submit → spinner → "Saved to `vault/generated/qa/<file>.md` — [Open]"
- Recent answers list (last 20, each linking to its saved file)

### 7.3 Wiki browser (stretch, non-core)

Built last, shipped only if core is solid. Strictly scoped:

- File tree of `vault/` on the left
- Right pane renders the selected `.md` via `react-markdown` + `remark-gfm` + `rehype-highlight`
- Breadcrumb navigation
- Internal markdown links are clickable, navigate within the browser

**Explicitly out of scope even if the browser is built:** in-browser search (use the Ask interface), backlinks panel, graph view, in-browser editing, tag explorer, dataview queries, any plugin system. Target: ~300–500 lines of React, one day of work. If it takes longer, cut it.

### 7.4 Menubar

- Icon states: idle / indexing / thinking / paused / error
- Tooltip: today's spend, files processed, error count
- Menu items: **Open ThoughtBase**, **Ask…**, **Pause/Resume**, **Quit ThoughtBase**

---

## 8. Daemon lifecycle

- **Process model:** Electron main process stays alive after window close. Menubar icon is the persistent UI. Daemon lives **inside the Electron main process** — no separate launchd agent, no sidecar runtime. "Quit ThoughtBase" from the menubar is the only way to stop it.
- **Trigger model:** `chokidar` / fsevents, react instantly. Per-file debounce of 2 seconds (editor atomic-write hygiene). No folder-level batching window.
- **Throttling (v1):** none beyond the manual pause button in the menubar. Always running by default. **Known rough edge:** will burn battery on laptops; real usage data will inform v1.1 throttling rules (on-battery pause, low-power mode detection, locked-screen boost).
- **First-run cost gate:** adding a source folder opens the dry-run preview modal. No background processing begins until the user clicks "Start indexing" with the estimated cost visible.

---

## 9. Cost control

### 9.1 Dry-run preview modal (required on every new source folder)

Before any LLM call:

1. Scan folder against whitelist. Count files. Estimate token counts from byte size (bytes / 4).
2. Compute estimated cost per tier using current routing.
3. Show modal:

```
~/Documents/Research
312 files match your filters (284 PDF, 28 MD) — ~1.2M tokens estimated.

  Tier 1 (GLM, extraction):         ≈ $0.00  (credits)
  Tier 2 (Claude Sonnet, pages):    ≈ $2.20
  Local (parse, index):             free

Estimated total:                    ≈ $2.20
Daily budget cap:                    $3.00   [Change]

[ Index everything (disable filters) ]

[ Cancel ]   [ Start indexing ]
```

### 9.2 Budget cap

- **Daily cap, default $3/day for v1.** User-configurable.
- Budget hit → queue pauses, menubar shows a calm banner ("Daily budget reached. Resumes midnight, or [Raise cap]"), resumes at midnight.
- **Budget-hit pause is a distinct state from `failed_jobs`.** Paused jobs are not failures; they're waiting.

### 9.3 Prompt caching

Every Claude call uses Anthropic prompt caching for system prompts and stable context (wiki indexes, entity registry). Typical savings on real-world bulk workloads: ~50%.

---

## 10. Error handling and observability (minimal v1 set)

### 10.1 Retry queue

- Every LLM call inside `LLMProvider` retries up to **3 attempts with exponential backoff (1s, 4s, 15s)**.
- After 3 failed attempts, the job is moved to the `failed_jobs` SQLite table. **The file is NOT added to the wiki.**
- `failed_jobs` columns: `id, file_path, timestamp, error_message, retry_count, job_type`.

### 10.2 Failed files UI

- Settings → "Failed Files" tab lists `failed_jobs` rows in reverse chronological order.
- Per-row: file path, error summary, `Retry` button (re-enqueues), `Ignore` button (deletes row).
- Menubar shows a small count badge when `failed_jobs` is non-empty.

### 10.3 Per-Ask hard cap

- Default **$0.50 per question**, user-configurable.
- Wraps every `answerQuestion` call in a running-cost tracker.
- On cap hit: agent loop stops, partial output is saved to the answer file, UI surfaces "exceeded budget, partial answer saved."

### 10.4 Budget cap is a distinct state

- Daily budget hit is not a failure. Queue pauses, banner in menubar, resume at midnight or on user override. Never written to `failed_jobs`.

### 10.5 Deferred to v1.1+

- Detailed error taxonomy (transient vs malformed vs permanent)
- Activity log feed UI with filters
- Spend breakdown tab with per-file cost attribution and projections
- Throttling predicates (on-battery, low-power, locked-screen)
- Catastrophic error handling with red-badge halt
- Dead-letter triage workflow
- Monthly summary notifications

---

## 11. Out of scope for v1

- Embeddings / vector DB / RAG-style chunking for retrieval
- Multi-agent orchestration
- Git integration (commits, history, rollback)
- Obsidian integration
- OCR for scanned PDFs *(available when Docling is installed — see §5.5)*
- Image ingestion / vision
- Code file ingestion beyond README-only opt-in
- Marp slide generation
- Matplotlib chart generation
- Fine-tuning / synthetic data
- Team / multi-user features
- Cloud sync
- Mobile
- Wiki browser advanced features (search, graph, backlinks, editing, plugins)
- Throttling beyond manual pause
- Detailed observability (activity feed, spend tab, projections)

---

## 12. Phase 2 candidates

- **Embeddings** as a scaling escape hatch when wiki size exceeds context window capacity
- **Bundled Docling** — package Docling + Python runtime inside the `.app` (pyoxidizer, portable Python, or Docling Serve sidecar) so high-quality parsing ships by default without requiring a separate `pip install`. First candidate v1.1 upgrade if install-rate data shows most users want Docling active.
- **Marp slides** as an Ask output format
- **Matplotlib charts** via sandboxed Python subprocess
- **Git integration** — optional auto-commit of vault changes
- **Throttling predicates** — on-battery pause, low-power detection, locked-screen boost
- **Full observability** — activity log UI, spend breakdown, projections
- **Deep-pass mode** — opt-in Opus 4.6 weekly health check + cross-vault insight synthesis
- **Local LLM providers** — Ollama / MLX for Tier 1 tasks in offline mode
- **Obsidian plugin** — optional plugin surfacing ThoughtBase data for users who prefer Obsidian

---

## 13. Deferred to implementation (not decided by talking)

- **Ask agent system prompt shape** — answered by writing real prompts and watching them fail against real data.
- **Exact chunking sizes and overlap** — tuned empirically once real files are flowing.
- **Entity canonicalization edge cases** — iterated as real duplicate-entity issues appear.
- **First-run onboarding copy** — written once the rest of the app works.
- **Model-specific prompt engineering** — each `LLMProvider` implementation owns its own prompts; tune them against real outputs.

---

## Development sequence (suggested)

1. Electron + React + TypeScript scaffold with menubar + single window.
2. SQLite schema and migration system.
3. `LLMProvider` interface + `ClaudeCliProvider` (POC) + `GlmProvider`.
4. File watcher with debounced enqueue.
5. `DocumentParser` interface + `LightweightParser` (always on) + `DoclingParser` (detected-at-startup optional). Parse → extract → canonicalize → reconcile → store entities (pipeline end-to-end for one file type).
6. Wiki page authoring + `index.md` maintenance.
7. Sidecar writer + seven safety invariants as unit tests.
8. Settings screen (folder management, budget, API keys, failed files).
9. Dry-run cost preview modal.
10. Ask interface (scope selector, submit, saved file link).
11. Retry queue + `failed_jobs` table + failed files UI.
12. Per-Ask cost cap.
13. Prompt caching + Anthropic provider.
14. Swap `ClaudeCliProvider` → `ClaudeApiProvider` for production builds.
15. *(Stretch)* Simple wiki browser.
