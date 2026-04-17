/**
 * §10.1 retry policy — up to 3 attempts with exponential backoff (1s, 4s, 15s).
 * On permanent failure the caller is expected to move the job to `failed_jobs`.
 *
 * `sleep` is injectable for testability — pass a fake to avoid real timers in tests.
 */

export interface RetryOptions {
  maxAttempts?: number;
  /** Delays in ms applied BEFORE attempts 2, 3, 4…. */
  delaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_DELAYS_MS = [1000, 4000, 15_000] as const;

export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: RetryOptions = {},
): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const delays = opts.delaysMs ?? DEFAULT_DELAYS_MS;
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= maxAttempts) break;
      const delay = delays[attempt - 1] ?? delays[delays.length - 1] ?? 0;
      await sleep(delay);
    }
  }
  throw lastErr;
}
