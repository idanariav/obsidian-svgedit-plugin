/**
 * Regression test: right-clicking an open drawing's tab and choosing
 * "Delete file" left the drawing open and unresponsive. Obsidian doesn't
 * reliably detach a custom TextFileView's leaf on its own when the backing
 * file disappears (notably via the tab's own context-menu delete), so
 * fileSync.ts's vault "delete" handler now closes any open leaf showing the
 * deleted file itself. That must happen unconditionally — it's basic view
 * lifecycle hygiene, not the "keep companion .svg/.png files in sync"
 * preference (`settings.keepInSync`), which the rest of the delete handler
 * (untouched here) is gated on.
 */

import { describe, it, expect, vi } from "vitest";
import { TFile } from "obsidian";
import { registerFileSyncHandlers, DRAWING_LINK_FLUSH_DELAY_MS, renameVersionExports, removeVersionExports } from "../src/fileSync";
import { replaceSvg, reconcileLinkedFiles, extractSvg, createDrawingTemplate, replaceSnapshots } from "../src/data/SvgData";

function makeFakePlugin(keepInSync: boolean, leaves: unknown[]) {
  const vaultHandlers: Record<string, (...args: unknown[]) => unknown> = {};
  const plugin = {
    settings: { keepInSync },
    svgDrawingPaths: new Set<string>(),
    registerEvent: vi.fn(),
    app: {
      metadataCache: {
        on: vi.fn(() => ({})),
        getFileCache: vi.fn(() => undefined),
      },
      vault: {
        adapter: { exists: vi.fn(async () => true) },
        on: vi.fn((event: string, cb: (...args: unknown[]) => unknown) => {
          vaultHandlers[event] = cb;
          return {};
        }),
        getAbstractFileByPath: vi.fn(() => null),
      },
      workspace: {
        getLeavesOfType: vi.fn(() => leaves),
      },
    },
  };
  return { plugin, vaultHandlers };
}

function makeLeaf(path: string) {
  const view = { file: { path }, markFileDeleted: vi.fn() };
  const leaf = { view, detach: vi.fn() };
  return leaf;
}

function deletedFile(path: string): TFile {
  return Object.assign(new TFile(), { path });
}

describe("fileSync: closing the tab of a deleted drawing", () => {
  it("detaches the leaf showing the deleted file, even with keepInSync off (the default)", () => {
    const matching = makeLeaf("Drawing.md");
    const other = makeLeaf("Other.md");
    const { plugin, vaultHandlers } = makeFakePlugin(false, [matching, other]);

    registerFileSyncHandlers(plugin as any);
    vaultHandlers.delete(deletedFile("Drawing.md"));

    expect(matching.view.markFileDeleted).toHaveBeenCalledOnce();
    expect(matching.detach).toHaveBeenCalledOnce();
    expect(other.view.markFileDeleted).not.toHaveBeenCalled();
    expect(other.detach).not.toHaveBeenCalled();
  });

  it("also detaches with keepInSync on -- closing the tab is not the companion-file-sync preference", () => {
    const matching = makeLeaf("Drawing.md");
    const { plugin, vaultHandlers } = makeFakePlugin(true, [matching]);

    registerFileSyncHandlers(plugin as any);
    vaultHandlers.delete(deletedFile("Drawing.md"));

    expect(matching.detach).toHaveBeenCalledOnce();
  });

  it("marks the view's file deleted before detaching, so unload doesn't try to save it", () => {
    const matching = makeLeaf("Drawing.md");
    const { plugin, vaultHandlers } = makeFakePlugin(false, [matching]);
    const order: string[] = [];
    matching.view.markFileDeleted.mockImplementation(() => order.push("markFileDeleted"));
    matching.detach.mockImplementation(() => order.push("detach"));

    registerFileSyncHandlers(plugin as any);
    vaultHandlers.delete(deletedFile("Drawing.md"));

    expect(order).toEqual(["markFileDeleted", "detach"]);
  });

  it("leaves unrelated open drawings alone when a different file is deleted", () => {
    const other = makeLeaf("Other.md");
    const { plugin, vaultHandlers } = makeFakePlugin(false, [other]);

    registerFileSyncHandlers(plugin as any);
    vaultHandlers.delete(deletedFile("Drawing.md"));

    expect(other.detach).not.toHaveBeenCalled();
  });
});

// ── Rename: rewriting data-vault-link in shapes and drawings ───────────────────
// Obsidian's link updater only fixes the plain-text "## Linked Files" section,
// which the plugin regenerates from the SVG's data-vault-link attributes on the
// next save. The rename handler must rewrite those attributes itself.

function tfile(path: string): TFile {
  const basename = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
  return Object.assign(new TFile(), { path, basename });
}

function makeRenamePlugin(files: Record<string, string>) {
  const vaultHandlers: Record<string, (...args: unknown[]) => unknown> = {};
  const fileObjs = new Map(Object.keys(files).map((p) => [p, tfile(p)]));
  const plugin = {
    settings: {
      keepInSync: false,
      userShapes: {
        categories: ["object"],
        shapes: {
          object: {
            Diamond: { svgContent: "<g/>", bbox: { x: 0, y: 0, width: 1, height: 1 }, linkedFile: "Diamond (framework)" },
            Ring: {
              svgContent: '<g><path data-vault-link="Diamond (framework)#small"/><path data-vault-link="Gold (framework)"/></g>',
              bbox: { x: 0, y: 0, width: 1, height: 1 },
            },
          },
        },
      },
    },
    svgDrawingPaths: new Set<string>(Object.keys(files)),
    registerEvent: vi.fn(),
    saveSettings: vi.fn(async () => {}),
    reloadUserDataInAllViews: vi.fn(),
    app: {
      metadataCache: {
        on: vi.fn(() => ({})),
        getFileCache: vi.fn(() => undefined),
        fileToLinktext: vi.fn((f: TFile) => f.basename),
      },
      vault: {
        adapter: { exists: vi.fn(async () => true) },
        on: vi.fn((event: string, cb: (...args: unknown[]) => unknown) => {
          vaultHandlers[event] = cb;
          return {};
        }),
        getAbstractFileByPath: vi.fn((p: string) => fileObjs.get(p) ?? null),
        cachedRead: vi.fn(async (f: TFile) => files[f.path]),
        read: vi.fn(async (f: TFile) => files[f.path]),
        modify: vi.fn(async (f: TFile, data: string) => { files[f.path] = data; }),
      },
      workspace: { getLeavesOfType: vi.fn(() => []) },
    },
  };
  return { plugin, vaultHandlers, files };
}

function drawingWith(svg: string): string {
  return reconcileLinkedFiles(replaceSvg("---\nsketch-editor-plugin: parsed\n---\n", svg, true), svg);
}

describe("fileSync: rename rewrites embedded vault links", () => {
  it("updates shape linkedFile and links baked into shape svgContent", async () => {
    const { plugin, vaultHandlers } = makeRenamePlugin({});
    registerFileSyncHandlers(plugin as never);
    vaultHandlers["rename"](tfile("Content/Motifs/Diamond (motif).md"), "Content/Frameworks/Diamond (framework).md");
    await vi.waitFor(() => expect(plugin.saveSettings).toHaveBeenCalled());
    const { Diamond, Ring } = plugin.settings.userShapes.shapes.object;
    expect(Diamond.linkedFile).toBe("Diamond (motif)");
    expect(Ring.svgContent).toBe('<g><path data-vault-link="Diamond (motif)#small"/><path data-vault-link="Gold (framework)"/></g>');
  });

  it("rewrites drawings after the quiet period, batching several renames into one pass", async () => {
    vi.useFakeTimers();
    try {
      const sketch = "Content/Sketches/s.md";
      const untouched = "Content/Sketches/t.md";
      const { plugin, vaultHandlers, files } = makeRenamePlugin({
        [sketch]: drawingWith('<svg><path data-vault-link="Diamond (framework)"/><path data-vault-link="Coal (framework)"/></svg>'),
        [untouched]: drawingWith('<svg><path data-vault-link="Rock (framework)"/></svg>'),
      });
      registerFileSyncHandlers(plugin as never);
      vaultHandlers["rename"](tfile("Content/Motifs/Diamond (motif).md"), "Content/Frameworks/Diamond (framework).md");
      vaultHandlers["rename"](tfile("Content/Motifs/Coal (motif).md"), "Content/Frameworks/Coal (framework).md");

      await vi.advanceTimersByTimeAsync(DRAWING_LINK_FLUSH_DELAY_MS - 1);
      expect(plugin.app.vault.modify).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(plugin.app.vault.modify).toHaveBeenCalledTimes(1));

      expect(extractSvg(files[sketch])).toBe('<svg><path data-vault-link="Diamond (motif)"/><path data-vault-link="Coal (motif)"/></svg>');
      expect(files[sketch]).toContain("- [[Diamond (motif)]]\n- [[Coal (motif)]]");
      expect(files[sketch]).not.toContain("(framework)");
      // The prefilter skips a drawing that links neither old nor new name.
      expect(plugin.app.vault.read).not.toHaveBeenCalledWith(expect.objectContaining({ path: untouched }));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("fileSync: rename carries per-frame exports along", () => {
  it("renames recorded frame exports and re-keys the manifest", async () => {
    const oldPath = "Content/Frameworks/Boat (framework).md";
    const newPath = "Content/Motifs/Boat (motif).md";
    const oldFrames = [
      "Scaffolding/Visuals/frameworks/Boat (framework)-boat_big.svg",
      "Scaffolding/Visuals/frameworks/Boat (framework)-boat_small.svg",
    ];
    const existing = new Map(oldFrames.map((p) => [p, tfile(p)]));
    const renamed: [string, string][] = [];
    const vaultHandlers: Record<string, (...args: unknown[]) => unknown> = {};
    const plugin = {
      settings: {
        keepInSync: true,
        userShapes: { categories: [], shapes: {} },
        exportFolderMappings: [
          { sourceFolder: "Content/Frameworks", exportFolder: "Scaffolding/Visuals/frameworks" },
          { sourceFolder: "Content/Motifs", exportFolder: "Scaffolding/Visuals/motifs" },
        ],
        frameExportManifest: { [oldPath]: [...oldFrames] } as Record<string, string[]>,
      },
      svgDrawingPaths: new Set<string>([oldPath]),
      registerEvent: vi.fn(),
      saveSettings: vi.fn(async () => {}),
      reloadUserDataInAllViews: vi.fn(),
      app: {
        metadataCache: {
          on: vi.fn(() => ({})),
          getFileCache: vi.fn(() => ({ frontmatter: { "sketch-editor-plugin": "parsed" } })),
          fileToLinktext: vi.fn((f: TFile) => f.basename),
        },
        vault: {
          adapter: { exists: vi.fn(async () => true) },
          on: vi.fn((event: string, cb: (...args: unknown[]) => unknown) => {
            vaultHandlers[event] = cb;
            return {};
          }),
          getAbstractFileByPath: vi.fn((p: string) => existing.get(p) ?? null),
          delete: vi.fn(async () => {}),
        },
        fileManager: {
          renameFile: vi.fn(async (f: TFile, to: string) => {
            renamed.push([f.path, to]);
            existing.delete(f.path);
          }),
        },
        workspace: { getLeavesOfType: vi.fn(() => []) },
      },
    };
    registerFileSyncHandlers(plugin as never);
    vaultHandlers["rename"](tfile(newPath), oldPath);
    await vi.waitFor(() => expect(plugin.settings.frameExportManifest[newPath]).toBeDefined());
    expect(renamed).toEqual([
      [oldFrames[0], "Scaffolding/Visuals/motifs/Boat (motif)-boat_big.svg"],
      [oldFrames[1], "Scaffolding/Visuals/motifs/Boat (motif)-boat_small.svg"],
    ]);
    expect(plugin.settings.frameExportManifest).toEqual({
      [newPath]: [
        "Scaffolding/Visuals/motifs/Boat (motif)-boat_big.svg",
        "Scaffolding/Visuals/motifs/Boat (motif)-boat_small.svg",
      ],
    });
  });
});

describe("fileSync: a version's exports follow the version", () => {
  function versionPlugin(paths: string[], manifest: Record<string, string[]>) {
    const existing = new Map(paths.map((p) => [p, tfile(p)]));
    const renamed: [string, string][] = [];
    const deleted: string[] = [];
    const vaultHandlers: Record<string, (...args: unknown[]) => unknown> = {};
    const plugin = {
      settings: {
        keepInSync: true,
        userShapes: { categories: [], shapes: {} },
        exportFolderMappings: [{ sourceFolder: "Draw", exportFolder: "Img" }],
        frameExportManifest: manifest,
      },
      svgDrawingPaths: new Set<string>(["Draw/board.md"]),
      registerEvent: vi.fn(),
      saveSettings: vi.fn(async () => {}),
      reloadUserDataInAllViews: vi.fn(),
      app: {
        metadataCache: {
          on: vi.fn(() => ({})),
          getFileCache: vi.fn(() => ({ frontmatter: { "sketch-editor-plugin": "parsed" } })),
          fileToLinktext: vi.fn((f: TFile) => f.basename),
        },
        vault: {
          adapter: { exists: vi.fn(async () => true) },
          on: vi.fn((event: string, cb: (...args: unknown[]) => unknown) => {
            vaultHandlers[event] = cb;
            return {};
          }),
          getAbstractFileByPath: vi.fn((p: string) => existing.get(p) ?? null),
          delete: vi.fn(async (f: TFile) => {
            deleted.push(f.path);
            existing.delete(f.path);
          }),
        },
        fileManager: {
          renameFile: vi.fn(async (f: TFile, to: string) => {
            renamed.push([f.path, to]);
            existing.delete(f.path);
            existing.set(to, tfile(to));
          }),
        },
        workspace: { getLeavesOfType: vi.fn(() => []) },
      },
    };
    return { plugin, existing, renamed, deleted, vaultHandlers };
  }

  it("renaming a version renames its recorded and plain exports through the file manager", async () => {
    const env = versionPlugin(
      ["Img/board-A.png", "Img/board-A-hero.svg", "Img/board.png", "Img/board-AB.png"],
      { "Draw/board.md::v1": ["Img/board-A.png", "Img/board-A-hero.svg"] },
    );
    await renameVersionExports(env.plugin as never, "Draw/board.md", { id: "v1", name: "Final" }, "A");
    expect(env.renamed).toEqual([
      ["Img/board-A.png", "Img/board-Final.png"],
      ["Img/board-A-hero.svg", "Img/board-Final-hero.svg"],
    ]);
    expect(env.plugin.settings.frameExportManifest).toEqual({
      "Draw/board.md::v1": ["Img/board-Final.png", "Img/board-Final-hero.svg"],
    });
    expect(env.existing.has("Img/board.png") && env.existing.has("Img/board-AB.png")).toBe(true);
  });

  it("deleting a version deletes its exports, not the drawing's or another version's", async () => {
    const env = versionPlugin(
      ["Img/board-A.png", "Img/board-A.svg", "Img/board-B.png", "Img/board.png"],
      { "Draw/board.md::v1": ["Img/board-A.png"], "Draw/board.md::v2": ["Img/board-B.png"] },
    );
    await removeVersionExports(env.plugin as never, "Draw/board.md", { id: "v1", name: "A" });
    expect(env.deleted.sort()).toEqual(["Img/board-A.png", "Img/board-A.svg"]);
    expect(env.plugin.settings.frameExportManifest).toEqual({ "Draw/board.md::v2": ["Img/board-B.png"] });
  });

  // One-off frame exports (the Export dialog) aren't in the manifest; they're found by their exact names.
  function withDrawing(paths: string[], manifest: Record<string, string[]>) {
    const env = versionPlugin(["Draw/board.md", ...paths], manifest);
    const framed = '<svg xmlns="http://www.w3.org/2000/svg"><rect data-frame="1" x="0" y="0" width="1" height="1"><title>Hero</title></rect></svg>';
    const content = replaceSnapshots(createDrawingTemplate(false, framed), [
      { id: "v1", name: "A", createdAt: "2026-01-01T00:00:00.000Z", svg: framed },
      { id: "v2", name: "A Hero", createdAt: "2026-01-02T00:00:00.000Z", svg: framed },
    ], false);
    Object.assign(env.plugin.app.vault, { read: vi.fn(async () => content) });
    return env;
  }

  it("deleting a version deletes its one-off frame exports, not a same-named version's image", async () => {
    // "A" + frame "Hero" and version "A Hero" both spell board-A-Hero: the version owns it.
    const env = withDrawing(["Img/board-A-Hero.png", "Img/board-A.png"], {});
    await removeVersionExports(env.plugin as never, "Draw/board.md", { id: "v1", name: "A" });
    expect(env.deleted).toEqual(["Img/board-A.png"]);
    const free = withDrawing(["Img/board-B-Hero.png"], {});
    await removeVersionExports(free.plugin as never, "Draw/board.md", { id: "v3", name: "B" });
    expect(free.deleted).toEqual(["Img/board-B-Hero.png"]);
  });

  it("renaming a version renames its one-off frame exports without recording them for auto-cleanup", async () => {
    const env = withDrawing(["Img/board-B-Hero.png"], {});
    await renameVersionExports(env.plugin as never, "Draw/board.md", { id: "v3", name: "Final" }, "B");
    expect(env.renamed).toEqual([["Img/board-B-Hero.png", "Img/board-Final-Hero.png"]]);
    expect(env.plugin.settings.frameExportManifest).toEqual({});
  });

  it("renaming the drawing carries every version's exports and re-keys them", async () => {
    const env = versionPlugin(
      ["Img/board-A.png", "Img/board-F.svg"],
      { "Draw/board.md": ["Img/board-F.svg"], "Draw/board.md::v1": ["Img/board-A.png"], "Draw/boards.md::v9": ["Img/boards-X.png"] },
    );
    registerFileSyncHandlers(env.plugin as never);
    env.vaultHandlers["rename"](tfile("Draw/plan.md"), "Draw/board.md");
    await vi.waitFor(() => expect(env.plugin.settings.frameExportManifest["Draw/plan.md::v1"]).toBeDefined());
    expect(env.plugin.settings.frameExportManifest).toEqual({
      "Draw/plan.md": ["Img/plan-F.svg"],
      "Draw/plan.md::v1": ["Img/plan-A.png"],
      "Draw/boards.md::v9": ["Img/boards-X.png"],
    });
  });

  it("deleting the drawing deletes every version's recorded exports", async () => {
    vi.useFakeTimers();
    try {
      const env = versionPlugin(["Img/board.png", "Img/board-A.png"], { "Draw/board.md::v1": ["Img/board-A.png"] });
      registerFileSyncHandlers(env.plugin as never);
      env.vaultHandlers["delete"](tfile("Draw/board.md"));
      await vi.advanceTimersByTimeAsync(600);
      expect(env.deleted.sort()).toEqual(["Img/board-A.png", "Img/board.png"]);
      expect(env.plugin.settings.frameExportManifest).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });
});
