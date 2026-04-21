import { describe, it, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGraphify } from "./graphify.js";

describe("runGraphify (external CLI wrapper)", () => {
  it("returns {ok:false, reason:'not-installed'} when the binary is missing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tb-graphify-"));
    try {
      const result = await runGraphify({
        wikiDir: dir,
        binary: "definitely-not-a-real-binary-tb-test",
        inheritStdio: false,
      });
      expect(result).toEqual({ ok: false, reason: "not-installed", missing: "claude" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns {ok:false, reason:'failed'} with exitCode when the binary exits non-zero", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tb-graphify-"));
    try {
      // `false` is the standard POSIX noop-that-exits-1 — perfect fake.
      const result = await runGraphify({
        wikiDir: dir,
        binary: "false",
        inheritStdio: false,
      });
      expect(result.ok).toBe(false);
      if (!result.ok && result.reason === "failed") {
        expect(result.exitCode).toBe(1);
      } else {
        throw new Error("expected failed result");
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns {ok:false, reason:'no-output'} when binary exits zero but graph.html is missing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tb-graphify-"));
    try {
      // `true` exits cleanly without writing anything → emulates the real
      // bug where claude said "want me to continue?" and silently gave up.
      const result = await runGraphify({
        wikiDir: dir,
        binary: "true",
        inheritStdio: false,
      });
      expect(result.ok).toBe(false);
      if (!result.ok && result.reason === "no-output") {
        expect(result.message).toMatch(/graph\.html was not written/);
      } else {
        throw new Error(`expected no-output result, got ${JSON.stringify(result)}`);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns {ok:true} when exit is zero AND graph.html exists on disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tb-graphify-"));
    try {
      const { mkdir, writeFile } = await import("node:fs/promises");
      await mkdir(join(dir, "graphify-out"), { recursive: true });
      await writeFile(join(dir, "graphify-out", "graph.html"), "<html></html>");
      const result = await runGraphify({
        wikiDir: dir,
        binary: "true",
        inheritStdio: false,
      });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.outputDir).toBe(join(dir, "graphify-out"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
