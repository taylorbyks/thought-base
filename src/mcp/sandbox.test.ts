import { describe, it, expect } from "vitest";
import { resolveInsideVault } from "./sandbox.js";

describe("resolveInsideVault", () => {
  it("accepts plain relative paths inside the vault", () => {
    expect(resolveInsideVault("/v", "wiki/index.md")).toBe("/v/wiki/index.md");
    expect(resolveInsideVault("/v", "./wiki/concepts/popper.md")).toBe(
      "/v/wiki/concepts/popper.md",
    );
  });

  it("accepts absolute paths that still fall under the vault", () => {
    expect(resolveInsideVault("/v", "/v/wiki/index.md")).toBe("/v/wiki/index.md");
  });

  it("rejects escape attempts via ..", () => {
    expect(() => resolveInsideVault("/v", "../etc/passwd")).toThrow(/outside/i);
    expect(() => resolveInsideVault("/v", "wiki/../../etc/passwd")).toThrow(/outside/i);
  });

  it("rejects absolute paths outside the vault", () => {
    expect(() => resolveInsideVault("/v", "/etc/passwd")).toThrow(/outside/i);
  });

  it("returns the vault root for empty / dot requests", () => {
    expect(resolveInsideVault("/v", "")).toBe("/v");
    expect(resolveInsideVault("/v", ".")).toBe("/v");
  });
});
