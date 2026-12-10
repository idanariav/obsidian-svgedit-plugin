import { describe, it, expect } from "vitest";
import { addSnapshot, chooseVersionName, isExpiredSnapshot, manualSnapshots, nextVersionName, pruneExpiredSnapshots } from "../../src/data/versions";
import type { DrawingSnapshot } from "../../src/data/SvgData";

const DAY = 86400000;
const snap = (name: string, daysAgo: number, auto = false): DrawingSnapshot => ({
  id: name,
  name,
  createdAt: new Date(Date.now() - daysAgo * DAY).toISOString(),
  svg: `<svg id="${name}"/>`,
  ...(auto ? { auto: true } : {}),
});

describe("addSnapshot", () => {
  it("throws when the manual pool is full, whatever the automatic pool holds", () => {
    const list = [0, 1, 2, 3, 4].map((i) => snap(`m${i}`, i));
    expect(() => addSnapshot(list, "m5", "<svg/>", { label: "d.md" })).toThrow(/"d.md" already has 5 versions/);
  });

  it("adds an automatic version beside 5 manual ones", () => {
    const list = [0, 1, 2, 3, 4].map((i) => snap(`m${i}`, i));
    const next = addSnapshot(list, "Before", "<svg/>", { auto: true });
    expect(next).toHaveLength(6);
    expect(next[5]).toMatchObject({ name: "Before", auto: true });
    expect(manualSnapshots(next)).toHaveLength(5);
  });

  it("drops the oldest automatic version when the automatic pool is full, never a manual one", () => {
    const list = [snap("m", 99), ...[3, 9, 1, 5, 2].map((d) => snap(`a${d}`, d, true))];
    const next = addSnapshot(list, "new", "<svg/>", { auto: true });
    expect(next.map((s) => s.name)).toEqual(["m", "a3", "a1", "a5", "a2", "new"]);
  });

  it("replaces a same-name version in place, keeping its id and taking the new kind", () => {
    const list = [snap("a", 1), snap("b", 2, true), snap("c", 3)];
    const next = addSnapshot(list, "b", "<svg id='new'/>");
    expect(next.map((s) => s.name)).toEqual(["a", "b", "c"]);
    expect(next[1]).toMatchObject({ id: "b", svg: "<svg id='new'/>" });
    expect(next[1].auto).toBeUndefined();
  });

  it("turning a same-name automatic version manual still respects the manual limit", () => {
    const list = [...[0, 1, 2, 3, 4].map((i) => snap(`m${i}`, i)), snap("a", 1, true)];
    expect(() => addSnapshot(list, "a", "<svg/>")).toThrow(/5 versions/);
    // ...while replacing a manual one with the same name is always allowed.
    expect(addSnapshot(list, "m2", "<svg/>")).toHaveLength(6);
  });
});

describe("expiry", () => {
  it("expires only automatic versions past the limit; 0 days never expires", () => {
    expect(isExpiredSnapshot(snap("a", 31, true), 30)).toBe(true);
    expect(isExpiredSnapshot(snap("a", 29, true), 30)).toBe(false);
    expect(isExpiredSnapshot(snap("m", 400), 30)).toBe(false);
    expect(isExpiredSnapshot(snap("a", 400, true), 0)).toBe(false);
  });

  it("prunes expired automatic versions and keeps the rest in order", () => {
    const list = [snap("m", 90), snap("old", 40, true), snap("new", 1, true)];
    expect(pruneExpiredSnapshots(list, 30).map((s) => s.name)).toEqual(["m", "new"]);
  });
});

describe("nextVersionName", () => {
  it("numbers after the manual versions, skipping a name still in use", () => {
    expect(nextVersionName([])).toBe("Version 1");
    // Version 1 was deleted: two manual versions left, but "Version 3" exists, so the default must not reuse it
    expect(nextVersionName([snap("Version 2", 2), snap("Version 3", 1), snap("Before", 0, true)])).toBe("Version 4");
  });
});

describe("chooseVersionName", () => {
  const list = [snap("Version 1", 1), snap("Draft", 0)];
  it("takes the typed name, trimmed, and falls back to the default when nothing was typed", () => {
    expect(chooseVersionName("  Final layout ", list)).toEqual({ name: "Final layout" });
    expect(chooseVersionName("   ", list)).toEqual({ name: "Version 3" });
  });
  it("refuses a name already in use, which would replace that version", () => {
    const r = chooseVersionName("Draft", list);
    expect("error" in r && r.error).toMatch(/"Draft" already exists/);
  });
});
