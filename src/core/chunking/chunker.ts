// Structure-aware chunker per DECISIONS.md §5.2 step 2.
// Strategy: if the full text fits under the target, emit a single chunk.
// Otherwise split on markdown heading boundaries (## / ### first, then #), and
// if a section is still too large, fall back to paragraph splits with overlap.

export interface ChunkerOptions {
  /** Target tokens per chunk; chunker tries not to exceed. Approx 4 chars/token. */
  targetTokens?: number;
  /** Tokens of overlap between adjacent chunks when falling back to paragraph split. */
  overlapTokens?: number;
}

export interface ChunkResult {
  ordinal: number;
  text: string;
  /** Heading trail leading into this chunk, if split on headings. */
  headings: string[];
}

const CHARS_PER_TOKEN = 4;

function tokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function splitByHeading(text: string, depth: number): string[] {
  const marker = "#".repeat(depth);
  // Split at the START of lines that begin with the marker.
  const re = new RegExp(`(^|\\n)(?=${marker} )`, "g");
  return text.split(re).filter((s) => s.trim().length > 0);
}

function splitByParagraph(
  text: string,
  targetTokens: number,
  overlapTokens: number,
): string[] {
  const paras = text.split(/\n{2,}/);
  const out: string[] = [];
  let buf = "";
  const tail = Math.max(0, overlapTokens * CHARS_PER_TOKEN);
  const flush = () => {
    if (buf.trim().length === 0) return;
    out.push(buf.trim());
    const overlap = buf.slice(Math.max(0, buf.length - tail));
    buf = overlap;
  };
  for (const p of paras) {
    if (tokens(buf + "\n\n" + p) > targetTokens && buf.length > 0) {
      flush();
    }
    buf = buf.length ? `${buf}\n\n${p}` : p;
  }
  if (buf.trim().length) out.push(buf.trim());
  return out;
}

function headingFor(block: string): string | undefined {
  const m = block.match(/^(#{1,6})\s+(.+?)\s*$/m);
  return m?.[2];
}

export function chunk(text: string, opts: ChunkerOptions = {}): ChunkResult[] {
  const targetTokens = opts.targetTokens ?? 1500;
  const overlapTokens = opts.overlapTokens ?? 200;

  if (tokens(text) <= targetTokens) {
    return [{ ordinal: 1, text, headings: [] }];
  }

  // Try ##, ###, #, in that order. The first depth whose split produces >1 piece wins.
  let blocks: string[] | null = null;
  for (const depth of [2, 3, 1]) {
    const s = splitByHeading(text, depth);
    if (s.length > 1) {
      blocks = s;
      break;
    }
  }
  if (!blocks) blocks = [text];

  const out: ChunkResult[] = [];
  let ordinal = 1;
  for (const block of blocks) {
    const h = headingFor(block);
    const headings = h ? [h] : [];
    if (tokens(block) <= targetTokens) {
      out.push({ ordinal: ordinal++, text: block.trim(), headings });
    } else {
      for (const piece of splitByParagraph(block, targetTokens, overlapTokens)) {
        out.push({ ordinal: ordinal++, text: piece, headings });
      }
    }
  }
  return out;
}
