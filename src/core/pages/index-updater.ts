import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LLMProvider } from "../llm/provider.js";

export interface IndexUpdaterOptions {
  router: LLMProvider;
  /** Passed through to callers that want debounced behaviour; the updater itself is queue-based. */
  debounceMs?: number;
}

/**
 * Maintains `index.md` files across the vault per §5.2 step 8.
 * Callers `enqueue(dir)` after any directory change; `flush()` writes one
 * index.md per pending directory via `router.updateIndex`.
 */
export class IndexUpdater {
  private readonly queue = new Set<string>();

  constructor(private readonly opts: IndexUpdaterOptions) {}

  enqueue(directory: string): void {
    this.queue.add(directory);
  }

  pendingCount(): number {
    return this.queue.size;
  }

  async flush(): Promise<void> {
    const pending = [...this.queue];
    this.queue.clear();
    await Promise.all(pending.map((d) => this.writeOne(d)));
  }

  private async writeOne(directory: string): Promise<void> {
    const body = await this.opts.router.updateIndex(directory);
    await mkdir(dirname(join(directory, "index.md")), { recursive: true });
    const frontmatter = [
      "---",
      `generated_by: thoughtbase`,
      `last_updated: ${new Date().toISOString()}`,
      "---",
      "",
    ].join("\n");
    await writeFile(join(directory, "index.md"), frontmatter + body.trim() + "\n", "utf8");
  }
}
