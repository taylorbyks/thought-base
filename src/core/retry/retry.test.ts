import { describe, it, expect, vi } from "vitest";
import { withRetry } from "./retry.js";

describe("withRetry", () => {
  it("returns the first-attempt result without sleeping when it succeeds", async () => {
    const sleep = vi.fn(async () => undefined);
    const fn = vi.fn(async () => "ok");
    const result = await withRetry(fn, { sleep });
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("retries up to 3 attempts with 1s/4s/15s backoff per §10.1", async () => {
    const sleep = vi.fn(async () => undefined);
    let calls = 0;
    const fn = vi.fn(async () => {
      calls++;
      if (calls < 3) throw new Error(`attempt ${calls} failed`);
      return "ok on 3rd";
    });
    const result = await withRetry(fn, { sleep });
    expect(result).toBe("ok on 3rd");
    expect(fn).toHaveBeenCalledTimes(3);
    // Two sleeps — after the 1st and 2nd failures, before retries 2 and 3.
    expect(sleep).toHaveBeenNthCalledWith(1, 1000);
    expect(sleep).toHaveBeenNthCalledWith(2, 4000);
  });

  it("after 3 failed attempts throws the last error (caller moves to failed_jobs)", async () => {
    const sleep = vi.fn(async () => undefined);
    const fn = vi.fn(async () => {
      throw new Error("persistent");
    });
    await expect(withRetry(fn, { sleep })).rejects.toThrow("persistent");
    expect(fn).toHaveBeenCalledTimes(3);
    // Sleeps at 1s and 4s (before 2nd and 3rd attempts); no sleep after 3rd since we give up.
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenNthCalledWith(1, 1000);
    expect(sleep).toHaveBeenNthCalledWith(2, 4000);
  });

  it("respects a custom maxAttempts", async () => {
    const sleep = vi.fn(async () => undefined);
    const fn = vi.fn(async () => {
      throw new Error("x");
    });
    await expect(withRetry(fn, { sleep, maxAttempts: 2 })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
