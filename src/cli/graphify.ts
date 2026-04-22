import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export type GraphifyResult =
  | { ok: true; outputDir: string }
  | { ok: false; reason: "not-installed"; missing: "claude" | "graphify" }
  | { ok: false; reason: "failed"; exitCode: number | null; stderr: string }
  | { ok: false; reason: "no-output"; message: string };

export interface GraphifyOptions {
  /** The .thoughtbase/wiki/ directory to graph. */
  wikiDir: string;
  /**
   * Inherit stdio so the user sees claude's progress live. Set false in tests
   * or when you want silent execution.
   */
  inheritStdio?: boolean;
  /**
   * For tests — override the claude binary name (e.g. "true", "false").
   * Defaults to "claude".
   */
  binary?: string;
}

/**
 * Runs the graphify skill against a ThoughtBase wiki dir by shelling out to
 * Claude Code in print mode: `claude -p "/graphify ."` from inside the wiki
 * directory. Graphify itself is a Claude Code skill — its actual graph-build
 * workflow is an LLM loop, not a plain CLI. The terminal-level `graphify`
 * binary only manages installation and queries against an existing graph.
 *
 * Returns structured results instead of throwing — the caller (usually
 * `tb build`) decides whether a missing binary is worth surfacing.
 */
export function runGraphify(opts: GraphifyOptions): Promise<GraphifyResult> {
  const bin = opts.binary ?? "claude";
  const wiki = opts.wikiDir;
  const outputDir = join(wiki, "graphify-out");
  const graphHtml = join(outputDir, "graph.html");
  return new Promise((resolve) => {
    // bypassPermissions is needed because the graphify skill runs python3
    // subprocesses (Bash tool calls) which `acceptEdits` alone won't allow.
    // Scope is limited to this single print-mode session.
    const child = spawn(
      bin,
      ["-p", "/graphify .", "--permission-mode", "bypassPermissions"],
      {
        cwd: wiki,
        stdio: opts.inheritStdio ? "inherit" : ["ignore", "pipe", "pipe"],
      },
    );

    let stderr = "";
    if (!opts.inheritStdio) {
      child.stderr?.on("data", (d) => (stderr += d.toString()));
    }

    child.on("error", (err) => {
      const e = err as NodeJS.ErrnoException;
      if (e.code === "ENOENT") {
        resolve({ ok: false, reason: "not-installed", missing: "claude" });
      } else {
        resolve({ ok: false, reason: "failed", exitCode: null, stderr: err.message });
      }
    });

    child.on("close", (code) => {
      if (code !== 0) {
        resolve({ ok: false, reason: "failed", exitCode: code, stderr });
        return;
      }
      // Claude exit-0 isn't proof the skill ran — it may have printed a
      // "want me to continue?" prompt and bailed politely. Verify the
      // actual artifact landed on disk.
      if (!existsSync(graphHtml)) {
        resolve({
          ok: false,
          reason: "no-output",
          message:
            `claude exited cleanly but ${graphHtml} was not written. The graphify ` +
            `skill may have asked for permission it couldn't get, or hit an error ` +
            `partway through. Try running \`claude -p "/graphify ." --permission-mode ` +
            `bypassPermissions\` from ${wiki} to see the full trace.`,
        });
        return;
      }
      resolve({ ok: true, outputDir });
    });
  });
}

export function graphifyInstallHint(missing: "claude" | "graphify" = "claude"): string {
  if (missing === "claude") {
    return [
      "claude CLI not on PATH — can't invoke the graphify skill.",
      "install Claude Code from https://claude.com/claude-code",
      "skip graph generation per-run with `tb build --no-graph`.",
    ].join("\n  ");
  }
  return [
    "graphify skill not installed in Claude Code — install once:",
    "  `uv tool install graphifyy && graphify install`",
    "  (or `pipx install graphifyy && graphify install`)",
    "skip graph generation per-run with `tb build --no-graph`.",
  ].join("\n  ");
}

/** Quick one-shot check used by `tb status` etc. Returns path if found. */
export function graphifyBinary(): string | null {
  const envPath = process.env.PATH?.split(":") ?? [];
  for (const p of envPath) {
    const candidate = join(p, "graphify");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}
