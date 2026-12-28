import { describe, it, expect, vi } from "vitest";
import { TFile } from "obsidian";
import { LayoutLibrary, layoutFolderOf, layoutFromStoredSvg, normalizeFolders, safeFileName } from "../../src/layouts/layoutLibrary";
import { createDrawingTemplate, extractSvg, getCanvasBg, getDrawingVersion, replaceSnapshots } from "../../src/data/SvgData";


const svg = (attrs: string, body = "<g class=\"layer\"><title>L</title><rect/></g>") =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;

function makeVault(initial: Record<string, string>) {
  const files = new Map(Object.entries(initial));
  const tfile = (path: string) => Object.assign(new TFile(), { path, extension: path.split(".").pop() });
  const vault = {
    files,
    getMarkdownFiles: () => [...files.keys()].filter((p) => p.endsWith(".md")).map(tfile),
    getAbstractFileByPath: (p: string) => (files.has(p) ? tfile(p) : null),
    cachedRead: async (f: TFile) => files.get(f.path)!,
    create: vi.fn(async (p: string, c: string) => { files.set(p, c); return tfile(p); }),
    createFolder: vi.fn(async (p: string) => { files.set(p, ""); }),
    getResourcePath: (f: TFile) => `app://${f.path}`,
  };
  const plugin = {
    manifest: { version: "9.9.9" },
    settings: { layoutFolders: ["Layouts", "Content/Frameworks"], compressDrawingData: false, exportFolderMappings: [{ sourceFolder: "Content/Frameworks", exportFolder: "Visuals/frameworks" }] },
    api: { exportDrawing: vi.fn(async () => {}) },
    registerEvent: vi.fn(),
    app: { vault, metadataCache: { fileToLinktext: (f: TFile) => f.path.split("/").pop()!.replace(/\.md$/, "") } },
  };
  return { vault, plugin, tfile, library: new LayoutLibrary(plugin as never) };
}

describe("layout library helpers", () => {
  it("matches files at any depth under a configured folder, not lookalike siblings", () => {
    const folders = normalizeFolders([" Layouts/ ", "", "Content/Frameworks"]);
    expect(folders).toEqual(["Layouts", "Content/Frameworks"]);
    expect(layoutFolderOf("Layouts/a.md", folders)).toBe("Layouts");
    expect(layoutFolderOf("Content/Frameworks/sub/b.md", folders)).toBe("Content/Frameworks");
    expect(layoutFolderOf("Layouts2/a.md", folders)).toBeNull();
  });

  it("reads size, plain-colour background and a clean SVG from a stored drawing", () => {
    const stored = svg('width="1080" height="1350" data-svgedit-canvas-bg="#f0ece4" data-svgedit-plugin-version="1.0.75"');
    const entry = layoutFromStoredSvg("Layouts/Poster.md", stored, "Layouts")!;
    expect(entry).toMatchObject({ id: "Layouts/Poster.md", name: "Poster", w: 1080, h: 1350, bg: "#f0ece4", group: "Layouts", readOnly: true });
    expect(entry.svg).not.toContain("data-svgedit-canvas-bg");
    expect(getDrawingVersion(entry.svg)).toBeNull();
    expect(layoutFromStoredSvg("x.md", svg(""), "L")).toBeNull();
  });

  it("keeps a gradient background", () => {
    const gradient = '<linearGradient id="g"><stop offset="0" stop-color="#ff0000"/></linearGradient>';
    const stored = svg(`width="10" height="10" data-svgedit-canvas-bg="gradient:${btoa(gradient)}"`);
    expect(layoutFromStoredSvg("L/G.md", stored, "L")).toMatchObject({ bg: "gradient", bgGradient: gradient });
  });

  it("strips characters a file name can't hold", () => {
    expect(safeFileName(' a/b: "c" [d] ')).toBe("ab c d");
  });
});

describe("LayoutLibrary", () => {
  it("lists drawings from the layout folders, in folder order, with vault link and export thumbnail", async () => {
    const env = makeVault({
      "Content/Frameworks/Iceberg (framework).md": createDrawingTemplate(false, svg('width="1080" height="1350"')),
      "Visuals/frameworks/Iceberg (framework).svg": "<svg/>",
      "Layouts/vertical_two.md": createDrawingTemplate(false, svg('width="1080" height="1350"')),
      "Other/ignored.md": createDrawingTemplate(false, svg('width="10" height="10"')),
    });
    await env.library.rebuild();
    const list = env.library.list();
    expect(list.map((l) => [l.group, l.name])).toEqual([["Layouts", "vertical_two"], ["Frameworks", "Iceberg (framework)"]]);
    expect(list[1]).toMatchObject({ vaultLink: "Iceberg (framework)", thumbnail: "app://Visuals/frameworks/Iceberg (framework).svg" });
    expect(list[0].thumbnail).toBeUndefined();
  });

  it("shows the active version's image as the thumbnail", async () => {
    const stored = svg('width="1080" height="1350"');
    const env = makeVault({
      "Layouts/a.md": replaceSnapshots(createDrawingTemplate(false, stored), [
        { id: "v1", name: "Dark", createdAt: "2026-01-01T00:00:00.000Z", svg: stored, active: true },
      ], false),
      "Layouts/a.png": "",
      "Layouts/a-Dark.png": "",
    });
    await env.library.rebuild();
    expect(env.library.list()[0].thumbnail).toBe("app://Layouts/a-Dark.png");
    env.vault.files.delete("Layouts/a-Dark.png");
    expect(env.library.list()[0].thumbnail).toBe("app://Layouts/a.png");
  });

  it("follows a file's edits, renames and removal", async () => {
    const env = makeVault({ "Layouts/a.md": createDrawingTemplate(false, svg('width="100" height="100"')) });
    await env.library.rebuild();
    env.vault.files.set("Layouts/a.md", createDrawingTemplate(false, svg('width="200" height="100"')));
    await env.library.refresh(env.tfile("Layouts/a.md"));
    expect(env.library.list()[0]).toMatchObject({ w: 200 });

    // A rename into a non-layout folder drops it; the vault no longer has the old path.
    env.vault.files.set("Elsewhere/a.md", env.vault.files.get("Layouts/a.md")!);
    env.vault.files.delete("Layouts/a.md");
    await env.library.refresh(env.tfile("Elsewhere/a.md"));
    await env.library.refresh(env.tfile("Layouts/a.md"));
    expect(env.library.list()).toEqual([]);
  });

  it("saves a captured canvas as a new, uniquely named drawing in the first folder", async () => {
    const env = makeVault({ "Layouts/Poster.md": createDrawingTemplate(false, svg('width="1" height="1"')) });
    await env.library.rebuild();
    const file = await env.library.save({ name: "Poster", w: 800, h: 600, bg: "#ff0000", svg: svg('width="800" height="600"') });
    expect(file.path).toBe("Layouts/Poster 1.md");
    const stored = extractSvg(env.vault.files.get("Layouts/Poster 1.md")!)!;
    expect(getCanvasBg(stored)).toBe("#ff0000");
    expect(getDrawingVersion(stored)).toBe("9.9.9");
    expect(env.library.list().map((l) => l.name)).toEqual(["Poster", "Poster 1"]);
    expect(env.plugin.api.exportDrawing).toHaveBeenCalledWith("Layouts/Poster 1.md");
  });

  it("refuses to save when no layout folder is set", async () => {
    const env = makeVault({});
    env.plugin.settings.layoutFolders = [];
    await expect(env.library.save({ name: "X", w: 1, h: 1, bg: "#fff", svg: svg('width="1" height="1"') })).rejects.toThrow(/No layout folder/);
  });
});
