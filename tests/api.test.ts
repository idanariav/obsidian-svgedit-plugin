import { describe, it, expect, vi } from "vitest";
import { TFile } from "obsidian";
import { createApi } from "../src/api";
import { createDrawingTemplate, extractSnapshots, getDrawingVersion, replaceSnapshots } from "../src/data/SvgData";
import { setActiveSnapshot } from "../src/data/versions";

vi.mock("../src/view/SvgView", () => ({ SvgView: class {} }));
vi.mock("../src/data/frontmatter", () => ({
  resolveEffectiveSettings: () => ({}),
  isSvgDrawingFile: (_app: unknown, f: { path: string }) => !f.path.endsWith("note.md"),
}));
const autoExport = vi.fn(async () => {});
vi.mock("../src/export/exporter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/export/exporter")>()),
  autoExport: (...a: unknown[]) => autoExport(...(a as [])),
}));

const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">${body}</svg>`;

function setup(initial: string | Record<string, string>, settings: Record<string, unknown> = {}) {
  const files: Record<string, string> = typeof initial === "string" ? { "d/obj.md": initial } : { ...initial };
  const tfiles = Object.keys(files).map((path) => Object.assign(new TFile(), { path }));
  const deleted: string[] = [];
  const plugin = {
    manifest: { version: "9.9.9" },
    settings: { compressDrawingData: true, autoVersionKeepDays: 30, exportFolderMappings: [], frameExportManifest: {}, ...settings },
    saveSettings: async () => {},
    app: {
      vault: {
        getAbstractFileByPath: (p: string) => tfiles.find((f) => f.path === p) ?? null,
        getMarkdownFiles: () => tfiles,
        read: async (f: TFile) => files[f.path],
        cachedRead: async (f: TFile) => files[f.path],
        modify: async (f: TFile, c: string) => void (files[f.path] = c),
        delete: async (f: TFile) => {
          deleted.push(f.path);
          tfiles.splice(tfiles.indexOf(f), 1);
        },
      },
      workspace: { getLeavesOfType: () => [] },
    },
  } as never;
  return {
    api: createApi(plugin), files, tfiles, deleted,
    settings: (plugin as { settings: { frameExportManifest: Record<string, string[]> } }).settings,
    get content() { return files["d/obj.md"]; },
  };
}

describe("SketchEditorApi", () => {
  it("writes a new drawing, stamps the version, snapshots the old one and exports", async () => {
    const env = setup(createDrawingTemplate(true, svg("<rect/>")));
    await env.api.writeDrawing("d/obj.md", svg("<circle/>"), { snapshot: "Before tiers" });

    const stored = await env.api.readDrawing("d/obj.md");
    expect(stored).toContain("<circle/>");
    expect(getDrawingVersion(stored!)).toBe("9.9.9");
    const snaps = extractSnapshots(env.content);
    expect(snaps.map((s) => s.name)).toEqual(["Before tiers"]);
    expect(snaps[0].svg).toContain("<rect/>");
    expect(autoExport).toHaveBeenCalled();
  });

  it("replaces a same-name snapshot instead of adding another", async () => {
    const env = setup(createDrawingTemplate(true, svg("<rect/>")));
    await env.api.writeDrawing("d/obj.md", svg("<circle/>"), { snapshot: "Before tiers" });
    await env.api.writeDrawing("d/obj.md", svg("<line/>"), { snapshot: "Before tiers" });
    const snaps = extractSnapshots(env.content);
    expect(snaps).toHaveLength(1);
    expect(snaps[0].svg).toContain("<circle/>");
  });

  it("refuses a new snapshot when the versions list is full", async () => {
    const env = setup(createDrawingTemplate(true, svg("<rect/>")));
    for (let i = 0; i < 5; i++) await env.api.writeDrawing("d/obj.md", svg(`<g id="v${i}"/>`), { snapshot: `v${i}` });
    await expect(env.api.writeDrawing("d/obj.md", svg("<line/>"), { snapshot: "v5" })).rejects.toThrow(/versions/);
  });

  it("saves a version without touching the live drawing or exporting", async () => {
    const env = setup(createDrawingTemplate(true, svg("<rect/>")));
    autoExport.mockClear();
    await env.api.saveVersion("d/obj.md", "Feedback r1", svg("<circle/>"));
    expect(await env.api.readDrawing("d/obj.md")).toContain("<rect/>");
    const snaps = extractSnapshots(env.content);
    expect(snaps.map((s) => s.name)).toEqual(["Feedback r1"]);
    expect(snaps[0].svg).toContain("<circle/>");
    expect(getDrawingVersion(snaps[0].svg)).toBe("9.9.9");
    expect(autoExport).not.toHaveBeenCalled();
    await env.api.saveVersion("d/obj.md", "Feedback r1", svg("<line/>"));
    expect(extractSnapshots(env.content)).toHaveLength(1);
  });

  it("lists, reads and deletes versions by name", async () => {
    const env = setup(createDrawingTemplate(true, svg("<rect/>")));
    await env.api.saveVersion("d/obj.md", "A", svg("<circle/>"));
    await env.api.saveVersion("d/obj.md", "B", svg("<line/>"), { auto: true });

    const list = await env.api.listVersions("d/obj.md");
    expect(list.map(({ name, auto, expired }) => ({ name, auto, expired }))).toEqual([
      { name: "A", auto: false, expired: false },
      { name: "B", auto: true, expired: false },
    ]);
    expect(await env.api.readVersion("d/obj.md", "B")).toContain("<line/>");
    expect(await env.api.readVersion("d/obj.md", "nope")).toBeNull();

    expect(await env.api.deleteVersion("d/obj.md", "A")).toBe(true);
    expect(await env.api.deleteVersion("d/obj.md", "A")).toBe(false);
    expect(extractSnapshots(env.content).map((s) => s.name)).toEqual(["B"]);
    expect(await env.api.readDrawing("d/obj.md")).toContain("<rect/>");
  });

  it("an automatic snapshot succeeds when the manual slots are full, dropping its oldest automatic one", async () => {
    const env = setup(createDrawingTemplate(true, svg("<rect/>")));
    for (let i = 0; i < 5; i++) await env.api.saveVersion("d/obj.md", `m${i}`, svg(`<g id="m${i}"/>`));
    for (let i = 0; i < 6; i++) {
      await env.api.writeDrawing("d/obj.md", svg(`<g id="w${i}"/>`), { snapshot: `auto${i}`, auto: true });
    }
    const names = extractSnapshots(env.content).map((s) => s.name);
    expect(names).toEqual(["m0", "m1", "m2", "m3", "m4", "auto1", "auto2", "auto3", "auto4", "auto5"]);
  });

  it("drops expired automatic versions when the versions are written", async () => {
    const env = setup(createDrawingTemplate(true, svg("<rect/>")));
    await env.api.saveVersion("d/obj.md", "old", svg("<circle/>"), { auto: true });
    await env.api.saveVersion("d/obj.md", "mine", svg("<circle/>"));
    vi.useFakeTimers({ now: Date.now() + 31 * 86400000, toFake: ["Date"] });
    try {
      expect((await env.api.listVersions("d/obj.md")).find((v) => v.name === "old")?.expired).toBe(true);
      await env.api.saveVersion("d/obj.md", "fresh", svg("<line/>"), { auto: true });
      expect(extractSnapshots(env.content).map((s) => s.name)).toEqual(["mine", "fresh"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists, removes and prunes versions across the vault, skipping non-drawings", async () => {
    const env = setup({
      "a.md": createDrawingTemplate(true, svg("<rect/>")),
      "b.md": createDrawingTemplate(false, svg("<rect/>")),
      "c.md": createDrawingTemplate(true, svg("<rect/>")),
      "note.md": "# not a drawing",
    });
    await env.api.saveVersion("a.md", "Before", svg("<circle/>"), { auto: true });
    await env.api.saveVersion("b.md", "Before", svg("<circle/>"));
    await env.api.saveVersion("b.md", "Keep", svg("<circle/>"));
    const untouched = env.files["c.md"];

    expect((await env.api.listAllVersions()).map((v) => `${v.path}:${v.name}`)).toEqual(["a.md:Before", "b.md:Before", "b.md:Keep"]);
    expect((await env.api.listAllVersions("Keep")).map((v) => v.path)).toEqual(["b.md"]);

    expect(await env.api.deleteVersionEverywhere("Before")).toEqual(["a.md", "b.md"]);
    expect((await env.api.listAllVersions()).map((v) => `${v.path}:${v.name}`)).toEqual(["b.md:Keep"]);
    expect(env.files["c.md"]).toBe(untouched);

    await env.api.saveVersion("a.md", "script", svg("<line/>"), { auto: true });
    vi.useFakeTimers({ now: Date.now() + 31 * 86400000, toFake: ["Date"] });
    try {
      expect(await env.api.pruneExpiredVersions()).toBe(1);
      expect((await env.api.listAllVersions()).map((v) => v.name)).toEqual(["Keep"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("exports under the active version's name, and none when no version is active", async () => {
    const env = setup(createDrawingTemplate(true, svg("<rect/>")));
    autoExport.mockClear();
    await env.api.exportDrawing("d/obj.md");
    expect((autoExport.mock.calls[0] as unknown[])[7]).toBeUndefined();

    await env.api.saveVersion("d/obj.md", "Draft A", svg("<circle/>"));
    const [a] = extractSnapshots(env.content);
    env.files["d/obj.md"] = replaceSnapshots(env.content, setActiveSnapshot(extractSnapshots(env.content), a.id), true);
    autoExport.mockClear();
    await env.api.exportDrawing("d/obj.md");
    expect((autoExport.mock.calls[0] as unknown[])[7]).toEqual({ id: a.id, name: "Draft A" });
  });

  it("deleting a version deletes its exported files and forgets them", async () => {
    const env = setup(createDrawingTemplate(true, svg("<rect/>")));
    await env.api.saveVersion("d/obj.md", "A", svg("<circle/>"));
    const [a] = extractSnapshots(env.content);
    for (const p of ["d/obj-A.png", "d/obj-A-hero.svg", "d/obj.png"]) env.tfiles.push(Object.assign(new TFile(), { path: p }));
    env.settings.frameExportManifest[`d/obj.md::${a.id}`] = ["d/obj-A-hero.svg"];

    expect(await env.api.deleteVersion("d/obj.md", "A")).toBe(true);
    expect(env.deleted.sort()).toEqual(["d/obj-A-hero.svg", "d/obj-A.png"]);
    expect(env.settings.frameExportManifest).toEqual({});
  });

  it("exports every drawing in a folder and reports failures without stopping", async () => {
    const env = setup({
      "x/a.md": createDrawingTemplate(true, svg("<rect/>")),
      "x/sub/b.md": createDrawingTemplate(true, svg("<rect/>")),
      "x/broken.md": "no drawing here",
      "xy/c.md": createDrawingTemplate(true, svg("<rect/>")),
      "x/note.md": "# not a drawing",
    });
    autoExport.mockClear();
    const res = await env.api.exportDrawings("x");
    expect(res.exported).toEqual(["x/a.md", "x/sub/b.md"]);
    expect(res.failed.map((f) => f.path)).toEqual(["x/broken.md"]);
    expect(autoExport).toHaveBeenCalledTimes(2);
    expect((await env.api.exportDrawings()).exported).toHaveLength(3);
  });
});
