import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { DocumentFormat, DocumentParser, ParsedDocument } from "./parser.js";
import { sanitizeText } from "./sanitize.js";
import { CODE_EXTENSIONS } from "../fs/filter.js";

type PDFParseCtor = new (opts: { data: Uint8Array; verbosity?: number }) => {
  getText(): Promise<{ pages: { text: string; num: number }[] }>;
  destroy(): Promise<void>;
};
type Turndown = {
  turndown(html: string): string;
};
type Mammoth = {
  extractRawText(input: { path?: string; buffer?: Buffer }): Promise<{ value: string }>;
};

let PDFParseClass: PDFParseCtor | null = null;
let turndown: Turndown | null = null;
let mammoth: Mammoth | null = null;
async function getPDFParse(): Promise<PDFParseCtor> {
  if (!PDFParseClass) {
    const m = (await import("pdf-parse")) as unknown as { PDFParse: PDFParseCtor };
    PDFParseClass = m.PDFParse;
  }
  return PDFParseClass;
}
async function getTurndown(): Promise<Turndown> {
  if (!turndown) {
    const mod = (await import("turndown")) as unknown as {
      default: new () => Turndown;
    };
    const Ctor = mod.default;
    turndown = new Ctor();
  }
  return turndown;
}
async function getMammoth(): Promise<Mammoth> {
  if (!mammoth) {
    mammoth = (await import("mammoth")) as unknown as Mammoth;
  }
  return mammoth;
}

const EXT_TO_FORMAT: Record<string, DocumentFormat> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".txt": "plain",
  ".text": "plain",
  ".rtf": "rtf",
  ".html": "html",
  ".htm": "html",
  ".pdf": "pdf",
  ".docx": "docx",
  ".epub": "epub",
  ".org": "org",
  ...Object.fromEntries(CODE_EXTENSIONS.map((ext) => [ext, "plain" as DocumentFormat])),
};

export class LightweightParser implements DocumentParser {
  public readonly name = "lightweight";

  supports(filePath: string): boolean {
    return extname(filePath).toLowerCase() in EXT_TO_FORMAT;
  }

  async parse(filePath: string): Promise<ParsedDocument> {
    const ext = extname(filePath).toLowerCase();
    const format = EXT_TO_FORMAT[ext];
    if (!format) {
      throw new Error(`LightweightParser: unsupported extension ${ext}`);
    }
    const raw = await this.parseRaw(filePath, format);
    // Every format goes through the sanitizer. PDF text layers in particular
    // can surface NUL bytes that would later break child_process.spawn().
    return { text: sanitizeText(raw), format, producedBy: this.name };
  }

  private async parseRaw(filePath: string, format: DocumentFormat): Promise<string> {
    switch (format) {
      case "markdown":
      case "plain":
      case "org":
      case "rtf":
        return readFile(filePath, "utf8");
      case "html": {
        const html = await readFile(filePath, "utf8");
        return (await getTurndown()).turndown(html);
      }
      case "pdf": {
        const buf = await readFile(filePath);
        const Ctor = await getPDFParse();
        const parser = new Ctor({ data: new Uint8Array(buf) });
        try {
          const result = await parser.getText();
          return result.pages.map((p) => p.text).join("\n\n");
        } finally {
          await parser.destroy().catch(() => undefined);
        }
      }
      case "docx":
        return (await getMammoth()).extractRawText({ path: filePath }).then((r) => r.value);
      default:
        throw new Error(`LightweightParser: ${format} parsing not implemented`);
    }
  }
}
