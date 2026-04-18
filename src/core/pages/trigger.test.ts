import { describe, it, expect } from "vitest";
import { shouldCreatePage } from "./trigger.js";

describe("shouldCreatePage", () => {
  it("AUTHORITATIVE: creates on first ingest when any mention has isPrimarySubject=true", () => {
    // §5.2 step 6: "entity is the explicit subject of a source file → auto-create on first ingest"
    expect(
      shouldCreatePage({
        distinctSourceFiles: 1,
        anyPrimarySubject: true,
        pageExists: false,
      }),
    ).toBe("create");
  });

  it("THRESHOLD: creates when ≥3 distinct files AND any is primary subject", () => {
    expect(
      shouldCreatePage({
        distinctSourceFiles: 3,
        anyPrimarySubject: true,
        pageExists: false,
      }),
    ).toBe("create");
  });

  it("DOES NOT create if entity has 2 files and no primary mention (waits for threshold)", () => {
    expect(
      shouldCreatePage({
        distinctSourceFiles: 2,
        anyPrimarySubject: false,
        pageExists: false,
      }),
    ).toBe("none");
  });

  it("DOES NOT recreate when page already exists (idempotent re-ingests are no-ops)", () => {
    expect(
      shouldCreatePage({
        distinctSourceFiles: 10,
        anyPrimarySubject: true,
        pageExists: true,
      }),
    ).toBe("none");
  });

  it("always creates for lazy requests (user clicks 'expand into page' or Ask references missing page)", () => {
    expect(
      shouldCreatePage({
        distinctSourceFiles: 0,
        anyPrimarySubject: false,
        pageExists: false,
        lazy: true,
      }),
    ).toBe("create");
  });
});
