/**
 * Tiny TTY-aware spinner with rotating "cool phrases" (cf. Claude Code's
 * Pondering... / Ruminating... line). Stays on one line, shows elapsed time,
 * and lets the caller `printAbove` arbitrary lines without clobbering state.
 *
 * Non-TTY fallback: prints the first phrase once, then lets `printAbove`
 * through as normal log lines. No ANSI escapes leak into piped/redirected
 * output.
 */

export const BUILD_PHRASES: readonly string[] = [
  "Consulting the stacks",
  "Rummaging through footnotes",
  "Synthesizing references",
  "Mulling citations",
  "Weaving the wiki",
  "Triangulating sources",
  "Summoning entities",
  "Drawing connections",
  "Pondering the corpus",
  "Unpacking PDFs",
  "Skimming appendices",
  "Indexing thought",
  "Cross-referencing",
  "Transcribing the margins",
  "Marshalling evidence",
];

export const GRAPHIFY_PHRASES: readonly string[] = [
  "Walking the AST",
  "Chunking for semantics",
  "Extracting entities",
  "Inferring relationships",
  "Leiden-clustering",
  "Hunting god nodes",
  "Finding surprising connections",
  "Counting edges",
  "Rendering vis.js",
  "Polishing the audit report",
  "Shuffling communities",
  "Scoring confidences",
];

const SPIN_FRAMES = ["✱", "✳", "✦", "✧", "✺"];

export interface SpinnerOptions {
  output?: NodeJS.WritableStream;
  /** Animation tick in ms. Default 120. */
  tickMs?: number;
  /** Phrase rotation interval in ms. Default 4000. */
  phraseRotateMs?: number;
  /** For tests — inject now() to advance virtual time. */
  now?: () => number;
}

export class Spinner {
  private timer: NodeJS.Timeout | null = null;
  private frame = 0;
  private startAt = 0;
  private phraseIdx = 0;
  private phraseNextAt = 0;
  private phrases: readonly string[] = [];
  private active = false;

  private readonly output: NodeJS.WritableStream;
  private readonly tickMs: number;
  private readonly phraseRotateMs: number;
  private readonly now: () => number;

  constructor(opts: SpinnerOptions = {}) {
    this.output = opts.output ?? process.stderr;
    this.tickMs = opts.tickMs ?? 120;
    this.phraseRotateMs = opts.phraseRotateMs ?? 4000;
    this.now = opts.now ?? (() => Date.now());
  }

  private isTTY(): boolean {
    return (this.output as { isTTY?: boolean }).isTTY === true;
  }

  start(phrases: readonly string[]): void {
    this.active = true;
    this.phrases = phrases.length > 0 ? phrases : ["Working"];
    this.phraseIdx = Math.floor(Math.random() * this.phrases.length);
    this.startAt = this.now();
    this.phraseNextAt = this.startAt + this.phraseRotateMs;
    this.frame = 0;

    if (!this.isTTY()) {
      this.output.write(`  ${this.phrases[this.phraseIdx]}...\n`);
      return;
    }
    this.render();
    this.timer = setInterval(() => this.render(), this.tickMs);
  }

  /** Swap the phrase pool mid-flight (e.g. build → graphify). */
  switchPhrases(phrases: readonly string[]): void {
    if (!this.active) return;
    this.phrases = phrases.length > 0 ? phrases : ["Working"];
    this.phraseIdx = 0;
    this.phraseNextAt = this.now() + this.phraseRotateMs;
    if (this.isTTY()) this.render();
    else this.output.write(`  ${this.phrases[0]}...\n`);
  }

  /** Write a log line above the spinner, leaving the spinner in place. */
  printAbove(line: string): void {
    const suffixed = line.endsWith("\n") ? line : `${line}\n`;
    if (!this.active || !this.isTTY()) {
      this.output.write(suffixed);
      return;
    }
    this.clearLine();
    this.output.write(suffixed);
    this.render();
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.isTTY()) this.clearLine();
  }

  private clearLine(): void {
    this.output.write("\r\x1b[2K");
  }

  private render(): void {
    if (!this.active) return;
    const now = this.now();
    if (now >= this.phraseNextAt) {
      this.phraseIdx = (this.phraseIdx + 1) % this.phrases.length;
      this.phraseNextAt = now + this.phraseRotateMs;
    }
    const phrase = this.phrases[this.phraseIdx] ?? "Working";
    const elapsed = Math.floor((now - this.startAt) / 1000);
    const mins = Math.floor(elapsed / 60);
    const secs = elapsed % 60;
    const time = mins > 0 ? `${mins}m${String(secs).padStart(2, "0")}s` : `${elapsed}s`;
    const ch = SPIN_FRAMES[this.frame % SPIN_FRAMES.length];
    this.frame++;
    this.clearLine();
    this.output.write(`  ${ch} ${phrase}...  (${time})`);
  }
}
