import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface FailedJob {
  filePath: string;
  jobType: string;
  errorMessage: string;
  retryCount: number;
  at: string; // ISO timestamp
}

/**
 * Append-only JSONL log of failed jobs. One line per failure. Cheaper than
 * a JSON array for a `tb build` that might accumulate failures over many runs.
 */
export class FailedJobsLog {
  constructor(private readonly path: string) {}

  async record(input: Omit<FailedJob, "at">): Promise<void> {
    const line = JSON.stringify({ ...input, at: new Date().toISOString() }) + "\n";
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, line, "utf8");
  }

  async list(): Promise<FailedJob[]> {
    try {
      const txt = await readFile(this.path, "utf8");
      return txt
        .split("\n")
        .filter((l) => l.trim().length > 0)
        .map((l) => JSON.parse(l) as FailedJob);
    } catch {
      return [];
    }
  }

  async count(): Promise<number> {
    return (await this.list()).length;
  }

  /** Replace log with `keep` rows — used by `tb retry`/`tb ignore`. */
  async rewrite(keep: FailedJob[]): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const body = keep.map((j) => JSON.stringify(j)).join("\n") + (keep.length ? "\n" : "");
    await writeFile(this.path, body, "utf8");
  }

  async clear(): Promise<void> {
    await this.rewrite([]);
  }
}
