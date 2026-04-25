import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDotenv } from "./dotenv.js";

let dir: string;
const SAVED = new Set<string>();
function trackEnvKey(k: string): void {
  SAVED.add(k);
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-env-"));
});
afterEach(async () => {
  for (const k of SAVED) delete process.env[k];
  SAVED.clear();
  await rm(dir, { recursive: true, force: true });
});

describe("loadDotenv", () => {
  it("returns no-op when no .env file is present", () => {
    const r = loadDotenv(dir);
    expect(r.loaded).toEqual([]);
    expect(r.path).toBeNull();
  });

  it("loads simple KEY=VALUE pairs into process.env", async () => {
    await writeFile(join(dir, ".env"), "TB_TEST_FOO=bar\nTB_TEST_BAZ=qux\n");
    trackEnvKey("TB_TEST_FOO");
    trackEnvKey("TB_TEST_BAZ");
    const r = loadDotenv(dir);
    expect(r.loaded.sort()).toEqual(["TB_TEST_BAZ", "TB_TEST_FOO"]);
    expect(process.env.TB_TEST_FOO).toBe("bar");
    expect(process.env.TB_TEST_BAZ).toBe("qux");
  });

  it("strips matching double or single quotes", async () => {
    await writeFile(
      join(dir, ".env"),
      `TB_TEST_DQ="value with = sign"\nTB_TEST_SQ='single quoted'\n`,
    );
    trackEnvKey("TB_TEST_DQ");
    trackEnvKey("TB_TEST_SQ");
    loadDotenv(dir);
    expect(process.env.TB_TEST_DQ).toBe("value with = sign");
    expect(process.env.TB_TEST_SQ).toBe("single quoted");
  });

  it("ignores comments and blank lines", async () => {
    await writeFile(
      join(dir, ".env"),
      `# a comment\n\nTB_TEST_OK=1\n   # indented comment\n`,
    );
    trackEnvKey("TB_TEST_OK");
    const r = loadDotenv(dir);
    expect(r.loaded).toEqual(["TB_TEST_OK"]);
  });

  it("does NOT overwrite vars already in process.env (shell env wins)", async () => {
    process.env.TB_TEST_PRESET = "from-shell";
    trackEnvKey("TB_TEST_PRESET");
    await writeFile(join(dir, ".env"), "TB_TEST_PRESET=from-file\n");
    const r = loadDotenv(dir);
    expect(r.loaded).toEqual([]);
    expect(process.env.TB_TEST_PRESET).toBe("from-shell");
  });
});
