import { describe, it, expect } from "vitest";
import { Writable } from "node:stream";
import { Spinner, BUILD_PHRASES, GRAPHIFY_PHRASES } from "./spinner.js";

/**
 * In-memory writable we can inspect, with a mutable isTTY flag so we can
 * exercise both the animated-TTY path and the plain-fallback path.
 */
class MemStream extends Writable {
  public readonly chunks: string[] = [];
  public isTTY: boolean;
  constructor(isTTY: boolean) {
    super();
    this.isTTY = isTTY;
  }
  override _write(chunk: Buffer | string, _enc: BufferEncoding, cb: () => void): void {
    this.chunks.push(chunk.toString());
    cb();
  }
  text(): string {
    return this.chunks.join("");
  }
}

describe("Spinner (non-TTY fallback)", () => {
  it("prints the phrase once on start and does not leak ANSI escapes", () => {
    const out = new MemStream(false);
    const s = new Spinner({ output: out });
    s.start(["Pondering"]);
    expect(out.text()).toMatch(/Pondering\.\.\./);
    expect(out.text()).not.toMatch(/\x1b\[/);
    s.stop();
  });

  it("printAbove just appends a line when not a TTY", () => {
    const out = new MemStream(false);
    const s = new Spinner({ output: out });
    s.start(["Thinking"]);
    s.printAbove("  ingest popper.md");
    expect(out.text()).toContain("ingest popper.md\n");
    s.stop();
  });
});

describe("Spinner (TTY path with fake clock)", () => {
  it("rotates phrases after the rotation interval elapses", () => {
    const out = new MemStream(true);
    let t = 1000;
    const s = new Spinner({
      output: out,
      now: () => t,
      phraseRotateMs: 1000,
      tickMs: 120,
    });
    s.start(["A", "B", "C"]);
    // Start picks a random starting index — advance enough ticks that we
    // observe at least two distinct phrases in output.
    for (let i = 0; i < 6; i++) {
      t += 1100;
      // tick the timer manually: rebuild frame + check render produced a line
      // (by calling printAbove which indirectly re-renders).
      s.printAbove(`step ${i}`);
    }
    const phrases = ["A", "B", "C"].filter((p) => out.text().includes(p + "..."));
    expect(phrases.length).toBeGreaterThanOrEqual(2);
    s.stop();
  });

  it("stop() clears the spinner line (no trailing junk)", () => {
    const out = new MemStream(true);
    const s = new Spinner({ output: out, now: () => 0 });
    s.start(["Only"]);
    s.stop();
    // After stop, the LAST thing written should be a clear-line escape.
    const last = out.chunks[out.chunks.length - 1] ?? "";
    expect(last).toBe("\r\x1b[2K");
  });

  it("switchPhrases swaps the pool mid-flight", () => {
    const out = new MemStream(true);
    let t = 0;
    const s = new Spinner({
      output: out,
      now: () => t,
      phraseRotateMs: 100,
    });
    s.start(BUILD_PHRASES);
    t += 10;
    s.switchPhrases(GRAPHIFY_PHRASES);
    t += 200;
    s.printAbove("tick");
    // Must have written at least one graphify-family phrase.
    const hit = GRAPHIFY_PHRASES.some((p) => out.text().includes(p + "..."));
    expect(hit).toBe(true);
    s.stop();
  });
});
