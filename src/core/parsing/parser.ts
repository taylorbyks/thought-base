// DocumentParser interface per DECISIONS.md §5.5.
// Two implementations: LightweightParser (pure TS, always bundled) and
// DoclingParser (optional Python CLI shell-out). A chain falls back to the
// lightweight parser on Docling failure, so no file ever loses its parse.

export type DocumentFormat =
  | "markdown"
  | "plain"
  | "html"
  | "pdf"
  | "docx"
  | "rtf"
  | "epub"
  | "org";

export interface ParsedDocument {
  /** Plain text suitable for downstream chunking / entity extraction. */
  text: string;
  format: DocumentFormat;
  /** The parser that produced this result, for observability. */
  producedBy: string;
  /** Optional structure — only populated when the parser produces it. */
  metadata?: {
    title?: string;
    headings?: string[];
    pageCount?: number;
  };
}

export interface DocumentParser {
  readonly name: string;
  supports(filePath: string): boolean;
  parse(filePath: string): Promise<ParsedDocument>;
}
