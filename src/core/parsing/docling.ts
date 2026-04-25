import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { sanitizeText } from "./sanitize.js";
import type { DocumentFormat, DocumentParser, ParsedDocument } from "./parser.js";

export interface DoclingExec {
  (args: { filePath: string; outputDir: string; timeoutMs?: number }): Promise<void>;
}

/** Default exec: spawns `docling <file> --to md --output <dir>`. */
export const defaultDoclingExec: DoclingExec = async ({ filePath, outputDir, timeoutMs }) => {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "docling",
      [filePath, "--to", "md", "--output", outputDir],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString()));
    const to = timeoutMs
      ? setTimeout(() => {
          child.kill("SIGTERM");
          reject(new Error(`docling timed out after ${timeoutMs}ms`));
        }, timeoutMs)
      : null;
    child.on("error", (err) => {
      if (to) clearTimeout(to);
      reject(err);
    });
    child.on("close", (code) => {
      if (to) clearTimeout(to);
      if (code === 0) resolve();
      else reject(new Error(`docling exited ${code}: ${stderr.trim()}`));
    });
  });
};

export interface DoclingOptions {
  exec?: DoclingExec;
  timeoutMs?: number;
}

const DOCLING_EXT_TO_FORMAT: Record<string, DocumentFormat> = {
  // Formats where Docling's structure-aware output is materially better than
  // LightweightParser's. Markdown/txt etc. stay on the lightweight path.
  ".pdf": "pdf",
  ".docx": "docx",
  ".html": "html",
  ".htm": "html",
  ".epub": "epub",
};

/**
 * Structure-aware parser that shells out to the `docling` Python CLI.
 * Preserves tables, reading-order on multi-column PDFs, formulas-as-LaTeX,
 * and does OCR on scanned PDFs. See DECISIONS.md §5.5.
 *
 * Only claims support for the formats where Docling provides clear uplift
 * over the lightweight path — plain markdown/txt/org stay on lightweight.
 */
export class DoclingParser implements DocumentParser {
  public readonly name = "docling";
  private readonly exec: DoclingExec;
  private readonly timeoutMs: number;

  constructor(opts: DoclingOptions = {}) {
    this.exec = opts.exec ?? defaultDoclingExec;
    this.timeoutMs = opts.timeoutMs ?? 300_000; // 5 min per file
  }

  supports(filePath: string): boolean {
    return extname(filePath).toLowerCase() in DOCLING_EXT_TO_FORMAT;
  }

  async parse(filePath: string): Promise<ParsedDocument> {
    const ext = extname(filePath).toLowerCase();
    const format = DOCLING_EXT_TO_FORMAT[ext];
    if (!format) {
      throw new Error(`DoclingParser: unsupported extension ${ext}`);
    }

    const outputDir = await mkdtemp(join(tmpdir(), "tb-docling-"));
    try {
      await this.exec({ filePath, outputDir, timeoutMs: this.timeoutMs });
      // Docling writes <basename>.md next to whatever name it derives. Files
      // with non-ASCII or spaces in their names can confuse us — be generous.
      const stem = basename(filePath, extname(filePath));
      const primary = join(outputDir, `${stem}.md`);
      let text: string;
      try {
        text = await readFile(primary, "utf8");
      } catch {
        // Fallback: pick the first .md in outputDir.
        const { readdir } = await import("node:fs/promises");
        const entries = await readdir(outputDir);
        const md = entries.find((e) => e.toLowerCase().endsWith(".md"));
        if (!md) throw new Error(`DoclingParser: no .md output for ${filePath}`);
        text = await readFile(join(outputDir, md), "utf8");
      }
      return { text: sanitizeText(text), format, producedBy: this.name };
    } finally {
      await rm(outputDir, { recursive: true, force: true });
    }
  }
}

/** Probe the environment once for `docling --version`. Cached. */
let doclingAvailable: boolean | null = null;
export async function isDoclingAvailable(): Promise<boolean> {
  if (doclingAvailable !== null) return doclingAvailable;
  doclingAvailable = await new Promise<boolean>((resolve) => {
    const child = spawn("docling", ["--version"], { stdio: "ignore" });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
  return doclingAvailable;
}

/** Test helper: reset the detection cache so each test sees a fresh probe. */
export function resetDoclingDetection(): void {
  doclingAvailable = null;
}
