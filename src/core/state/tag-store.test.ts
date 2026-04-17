import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TagStore } from "./tag-store.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tb-tags-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("TagStore", () => {
  it("add records tag→entity relations and entitiesFor reads them back", async () => {
    const s = await TagStore.open(join(dir, "tags.json"));
    s.add("philosophy-of-science", "e_popper");
    s.add("philosophy-of-science", "e_falsifiability");
    s.add("other", "e_popper");
    expect(s.entitiesFor("philosophy-of-science").sort()).toEqual([
      "e_falsifiability",
      "e_popper",
    ]);
    expect(s.entitiesFor("other")).toEqual(["e_popper"]);
  });

  it("normalizes tags so different casings/separators collide", async () => {
    const s = await TagStore.open(join(dir, "tags.json"));
    s.add("Philosophy of Science", "e_1");
    s.add("philosophy_of_science", "e_2");
    s.add("philosophy-of-science", "e_3");
    expect(s.entitiesFor("philosophy-of-science").sort()).toEqual(["e_1", "e_2", "e_3"]);
  });

  it("tagsAtLeast filters tags by minimum entity count", async () => {
    const s = await TagStore.open(join(dir, "tags.json"));
    s.add("a", "e1");
    s.add("a", "e2");
    s.add("b", "e3"); // only 1 entity, below threshold
    s.add("c", "e1");
    s.add("c", "e4");
    s.add("c", "e5");
    const out = s.tagsAtLeast(2).map((t) => t.tag);
    expect(out).toEqual(["a", "c"]);
  });

  it("persists and reloads: file on disk matches in-memory state", async () => {
    const path = join(dir, "tags.json");
    const a = await TagStore.open(path);
    a.add("reinforcement-learning", "e_rl");
    a.add("reinforcement-learning", "e_ppo");
    await a.save();
    const raw = JSON.parse(await readFile(path, "utf8")) as Record<string, string[]>;
    expect(raw["reinforcement-learning"]?.sort()).toEqual(["e_ppo", "e_rl"]);

    const b = await TagStore.open(path);
    expect(b.entitiesFor("reinforcement-learning").sort()).toEqual(["e_ppo", "e_rl"]);
  });

  it("tolerates missing file on open (fresh empty store)", async () => {
    const s = await TagStore.open(join(dir, "never-created.json"));
    expect(s.size()).toBe(0);
  });
});
