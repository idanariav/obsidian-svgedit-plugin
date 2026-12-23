import { describe, it, expect } from "vitest";
import {
  activeSnapshot, addSnapshot, chooseVersionName, isExpiredSnapshot, keepOriginal, manualSnapshots, nextVersionName,
  pruneExpiredSnapshots, setActiveSnapshot, versionFileSuffix, versionNameError,
} from "../../src/data/versions";
import { MAX_DRAWING_SNAPSHOTS, MAX_KEPT_ORIGINALS } from "../../src/constants";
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
  it("refuses a name that would export to another version's file", () => {
    const r = chooseVersionName("Version  1", list);
    expect("error" in r && r.error).toMatch(/same file as version "Version 1"/);
  });
});

describe("version export names", () => {
  const list = [snap("Draft A", 1), snap("B", 0)];
  it("suffixes a version's exports with its filename-safe name", () => {
    expect(versionFileSuffix("Draft A")).toBe("-Draft-A");
    expect(versionFileSuffix("a/b:c")).toBe("-abc");
  });
  it("refuses names with no filename-safe characters, taken names and colliding suffixes; a rename may keep its own", () => {
    expect(versionNameError("???", list)).toMatch(/no characters/);
    expect(versionNameError("B", list)).toMatch(/already exists/);
    expect(versionNameError("Draft-A", list)).toMatch(/same file as version "Draft A"/);
    expect(versionNameError("Draft-A", list, "Draft A")).toBeNull();
    expect(versionNameError("b", list)).toMatch(/same file as version "B"/); // one file on case-insensitive disks
    expect(versionNameError("C", list)).toBeNull();
  });
  it("addSnapshot refuses a new name that collides, but replaces a same-named version", () => {
    expect(() => addSnapshot(list, "Draft-A", "<svg/>")).toThrow(/same file/);
    expect(addSnapshot(list, "B", "<svg id='n'/>")).toHaveLength(2);
  });
});

describe("active version", () => {
  it("is at most one, and setting none clears it", () => {
    const list = [snap("a", 2), snap("b", 1)];
    const a = setActiveSnapshot(list, "a");
    expect(activeSnapshot(a)?.name).toBe("a");
    const b = setActiveSnapshot(a, "b");
    expect(b.filter((s) => s.active).map((s) => s.name)).toEqual(["b"]);
    expect(activeSnapshot(setActiveSnapshot(b, null))).toBeUndefined();
    expect("active" in setActiveSnapshot(b, null)[1]).toBe(false);
  });
  it("survives a replace by name", () => {
    const list = setActiveSnapshot([snap("a", 2)], "a");
    expect(addSnapshot(list, "a", "<svg id='new'/>")[0].active).toBe(true);
  });
  it("never expires, and is not the automatic version a full pool drops", () => {
    const old = { ...snap("old", 40, true), active: true };
    expect(isExpiredSnapshot(old, 30)).toBe(false);
    expect(pruneExpiredSnapshots([old], 30)).toEqual([old]);
    const autos = [old, ...[1, 2, 3, 4].map((d) => snap(`a${d}`, d, true))];
    expect(addSnapshot(autos, "new", "<svg/>", { auto: true }).map((s) => s.name)).toEqual(["old", "a1", "a2", "a3", "new"]);
  });
});

describe("keepOriginal", () => {
  const manual = (n: number): DrawingSnapshot[] =>
    Array.from({ length: n }, (_, i) => ({ id: `m${i}`, name: `Version ${i + 1}`, createdAt: "2026-01-01T00:00:00Z", svg: `<svg id="m${i}"/>` }));

  it("keeps a copy even when every manual slot is full, and takes no slot", () => {
    const list = keepOriginal(manual(MAX_DRAWING_SNAPSHOTS), "<svg/>");
    expect(list).toHaveLength(MAX_DRAWING_SNAPSHOTS + 1);
    expect(manualSnapshots(list)).toHaveLength(MAX_DRAWING_SNAPSHOTS);
    expect(() => addSnapshot(keepOriginal(manual(MAX_DRAWING_SNAPSHOTS - 1), "<svg/>"), "Last", "<svg/>")).not.toThrow();
  });

  it("never expires", () => {
    const list = keepOriginal([], "<svg/>");
    expect(pruneExpiredSnapshots(list, 1, Date.now() + 365 * 86400000)).toEqual(list);
  });

  it("is bounded: past the limit the newest copy is replaced, the earlier ones stay", () => {
    let list: DrawingSnapshot[] = [];
    for (let i = 0; i <= MAX_KEPT_ORIGINALS; i++) list = keepOriginal(list, `<svg id="o${i}"/>`);
    expect(list.map((s) => s.svg)).toEqual(['<svg id="o0"/>', '<svg id="o1"/>', `<svg id="o${MAX_KEPT_ORIGINALS}"/>`]);
    expect(new Set(list.map((s) => s.name)).size).toBe(MAX_KEPT_ORIGINALS);
  });
});
