import type { DocumentParser, ParsedDocument } from "./parser.js";
import { LightweightParser } from "./lightweight.js";
import { DoclingParser, isDoclingAvailable } from "./docling.js";

/**
 * Try parsers in order. First one that `supports()` the file gets a crack;
 * on runtime failure, fall through to the next. `LightweightParser` is
 * always last so every supported extension has at least one way to parse.
 */
export class ParserChain implements DocumentParser {
  public readonly name: string;
  constructor(private readonly parsers: readonly DocumentParser[]) {
    this.name = `chain(${parsers.map((p) => p.name).join("→")})`;
  }

  supports(filePath: string): boolean {
    return this.parsers.some((p) => p.supports(filePath));
  }

  async parse(filePath: string): Promise<ParsedDocument> {
    let lastErr: unknown;
    for (const p of this.parsers) {
      if (!p.supports(filePath)) continue;
      try {
        return await p.parse(filePath);
      } catch (err) {
        lastErr = err;
        // Fall through to the next parser in the chain.
      }
    }
    throw new Error(
      `ParserChain: no parser handled ${filePath}${lastErr ? ` — last error: ${String(lastErr)}` : ""}`,
    );
  }

  /**
   * Build a chain from the current environment: `[DoclingParser?, LightweightParser]`.
   * Docling is probed once via `docling --version`; if it's on PATH, it
   * goes ahead of LightweightParser so PDFs / DOCX get structure-aware
   * extraction. Otherwise the chain is just lightweight.
   */
  static async auto(): Promise<ParserChain> {
    const parsers: DocumentParser[] = [];
    if (await isDoclingAvailable()) {
      parsers.push(new DoclingParser());
    }
    parsers.push(new LightweightParser());
    return new ParserChain(parsers);
  }
}
