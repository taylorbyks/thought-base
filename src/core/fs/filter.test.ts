import { describe, it, expect } from "vitest";
import { shouldIndex, DEFAULT_WHITELIST, DEFAULT_MAX_BYTES } from "./filter.js";

describe("shouldIndex", () => {
  it("accepts whitelisted markdown files under the size cap", () => {
    const result = shouldIndex({
      path: "/books/sapiens.md",
      sizeBytes: 100_000,
    });
    expect(result).toEqual({ ok: true });
  });

  it("rejects non-whitelisted extensions with a reason", () => {
    // Code files, images, video, binaries, etc. are hard-excluded per §5.1 step 5.
    const result = shouldIndex({
      path: "/repo/main.ts",
      sizeBytes: 2_000,
    });
    expect(result).toEqual({ ok: false, reason: "extension-not-whitelisted" });
  });

  it("rejects files over the 10 MB cap", () => {
    const result = shouldIndex({
      path: "/huge.pdf",
      sizeBytes: 11 * 1024 * 1024,
    });
    expect(result).toEqual({ ok: false, reason: "too-large" });
  });

  it("rejects files inside excluded directories (node_modules, .git, dist, venv)", () => {
    for (const dir of ["node_modules", ".git", "venv", "dist", "build", "Library"]) {
      expect(shouldIndex({ path: `/repo/${dir}/x.md`, sizeBytes: 10 }).ok).toBe(false);
    }
  });

  it("respects the indexEverything override (disables whitelist AND excluded dirs, NOT size cap)", () => {
    // §5.1 step 7: "the dry-run modal exposes an 'index everything' toggle that disables the whitelist".
    // Size cap is a safety mechanism, not a filter — keep it even under override.
    expect(
      shouldIndex({ path: "/repo/main.ts", sizeBytes: 100 }, { indexEverything: true }),
    ).toEqual({ ok: true });
    expect(
      shouldIndex({ path: "/repo/node_modules/x.md", sizeBytes: 100 }, { indexEverything: true }),
    ).toEqual({ ok: true });
    expect(
      shouldIndex({ path: "/huge.pdf", sizeBytes: 11 * 1024 * 1024 }, { indexEverything: true }),
    ).toEqual({ ok: false, reason: "too-large" });
  });

  it("excludes coverage and build artifact directories", () => {
    for (const dir of ["htmlcov", "coverage", ".pytest_cache", ".mypy_cache", ".tox", ".eggs"]) {
      expect(shouldIndex({ path: `/repo/${dir}/x.html`, sizeBytes: 10 })).toEqual({
        ok: false,
        reason: "excluded-directory",
      });
    }
  });

  it("excludes *.egg-info directories by suffix match", () => {
    expect(
      shouldIndex({ path: "/repo/customer_manager_service.egg-info/PKG-INFO", sizeBytes: 100 }),
    ).toEqual({ ok: false, reason: "excluded-directory" });
    expect(
      shouldIndex({ path: "/repo/foo.egg-info/SOURCES.txt", sizeBytes: 100 }),
    ).toEqual({ ok: false, reason: "excluded-directory" });
  });

  it("includeCode: true allows source code extensions like .py and .ts", () => {
    expect(
      shouldIndex({ path: "/repo/main.py", sizeBytes: 1_000 }, { includeCode: true }),
    ).toEqual({ ok: true });
    expect(
      shouldIndex({ path: "/repo/app.ts", sizeBytes: 1_000 }, { includeCode: true }),
    ).toEqual({ ok: true });
  });

  it("has the v1 whitelist and size cap constants", () => {
    // Contract test: surface the defaults so callers can display them in the dry-run modal.
    expect(DEFAULT_WHITELIST).toEqual(
      expect.arrayContaining([".md", ".txt", ".pdf", ".docx", ".rtf", ".html", ".epub", ".org"]),
    );
    expect(DEFAULT_MAX_BYTES).toBe(10 * 1024 * 1024);
  });
});
