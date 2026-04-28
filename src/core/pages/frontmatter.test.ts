import { describe, it, expect } from "vitest";
import { parseFrontmatter, stripFrontmatter } from "./frontmatter.js";

describe("stripFrontmatter", () => {
  it("returns input unchanged when there's no frontmatter", () => {
    expect(stripFrontmatter("# Just a body")).toBe("# Just a body");
  });
  it("removes a well-formed --- ... --- block and leading blank lines", () => {
    const md = `---\ntitle: X\n---\n\n# Body\n\nText.`;
    expect(stripFrontmatter(md)).toBe("# Body\n\nText.");
  });
  it("returns input unchanged when frontmatter is unterminated (failsafe)", () => {
    const broken = "---\ntitle: X\n# never closed\nbody";
    expect(stripFrontmatter(broken)).toBe(broken);
  });
});

describe("parseFrontmatter", () => {
  it("parses scalars (string/number/boolean) into data", () => {
    const md = `---\ntitle: Karl Popper\nmentions_count: 12\nactive: true\n---\n\nBody.`;
    const r = parseFrontmatter(md);
    expect(r.data.title).toBe("Karl Popper");
    expect(r.data.mentions_count).toBe(12);
    expect(r.data.active).toBe(true);
    expect(r.body).toBe("Body.");
  });
  it("parses inline string arrays with quoted entries", () => {
    const md = `---\nsource_files: ["a.pdf", "b.docx"]\nconcepts: ["Karl Popper"]\n---\n\nx`;
    const r = parseFrontmatter(md);
    expect(r.data.source_files).toEqual(["a.pdf", "b.docx"]);
    expect(r.data.concepts).toEqual(["Karl Popper"]);
  });
  it("parses an empty inline array as []", () => {
    const md = `---\nsource_files: []\n---\n\nbody`;
    expect(parseFrontmatter(md).data.source_files).toEqual([]);
  });
  it("returns empty data + full body on input with no frontmatter", () => {
    expect(parseFrontmatter("# Just a body")).toEqual({ data: {}, body: "# Just a body" });
  });
  it("handles an unterminated frontmatter block as no frontmatter (no throw)", () => {
    const broken = "---\ntitle: X\nno closing fence";
    expect(parseFrontmatter(broken)).toEqual({ data: {}, body: broken });
  });
});
