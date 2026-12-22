/**
 * The active version: restoring or saving a version makes it the one the drawing's exports are named after
 * (`drawing-<version>.png`), renaming a version renames its exports, deleting it deletes them. Same fake-editor
 * harness as SvgView-dirty.test.ts; the file moves themselves are covered in fileSync.test.ts.
 */

import { describe, it, expect, vi } from "vitest";

const hoisted = vi.hoisted(() => {
  const instances: FakeSvgEditor[] = [];

  class FakeSvgEditor {
    configObj = { pref: () => undefined };
    svgCanvas = {
      getSvgString: () => "",
      svgCanvasToString: () => "",
      getSvgOption: () => ({}) as { apply?: boolean },
      setSvgOption: () => {},
      handlers: {} as Record<string, Array<(win: unknown, detail: unknown) => void>>,
      bind(ev: string, f: (win: unknown, detail: unknown) => void): void {
        (this.handlers[ev] ??= []).push(f);
      },
      fire(ev: string, detail?: unknown): void {
        for (const f of this.handlers[ev] ?? []) f(window, detail);
      },
      modeEvent: new CustomEvent("modeChange"),
      mode: "select",
      toolLocked: false,
      getMode(): string {
        return this.mode;
      },
      getToolLocked(): boolean {
        return this.toolLocked;
      },
    };

    constructor(_container: HTMLElement) {
      instances.push(this);
    }
    setConfig(): void {}
    async init(): Promise<void> {}
    reloadUserData(): void {}
    async loadFromString(): Promise<void> {}
    setBackground(): void {}
  }

  return { FakeSvgEditor, instances };
});

vi.mock("svgedit-editor", () => ({ default: hoisted.FakeSvgEditor }));

const fileSync = vi.hoisted(() => ({ renameVersionExports: vi.fn(async () => {}), removeVersionExports: vi.fn(async () => {}) }));
vi.mock("../../src/fileSync", () => fileSync);
vi.mock("../../src/data/lockedEmbeds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/data/lockedEmbeds")>()),
  refreshLockedEmbeds: async (_app: unknown, svg: string) => svg,
}));

const { SvgView } = await import("../../src/view/SvgView");

function makeFakePlugin() {
  return {
    manifest: { version: "1.0.0" },
    settings: {
      editorTheme: "light",
      uiModeMobile: "standard",
      uiModeDesktop: "standard",
      autosaveSeconds: 0,
      compressDrawingData: false,
      paletteOverrides: {},
      userShapes: {},
      hotkeyOverrides: {},
      favorites: [],
      classLibrary: [],
      canvasPresets: [],
      canvasLayouts: [],
      fontsFolder: "",
      debugLogging: true,
    },
    debugLog: { log: vi.fn() },
    saveSettings: vi.fn(async () => {}),
    reloadUserDataInAllViews: vi.fn(),
  };
}

function makeFakeApp() {
  return {
    workspace: {
      on: vi.fn(() => ({})),
      getActiveViewOfType: vi.fn(() => null),
    },
    scope: undefined,
    vault: {},
    metadataCache: {},
  };
}


const snap = (id: string, name: string) => ({ id, name, createdAt: new Date().toISOString(), svg: `<svg xmlns="http://www.w3.org/2000/svg" id="${id}"/>` });

describe("SvgView active version", () => {
  const open = async () => {
    hoisted.instances.length = 0;
    fileSync.renameVersionExports.mockClear();
    fileSync.removeVersionExports.mockClear();
    const plugin = makeFakePlugin();
    const view = new SvgView({ app: makeFakeApp() } as any, plugin as any) as any;
    await view.onload();
    view.file = { path: "d/board.md" };
    view.save = vi.fn(async () => {});
    view.snapshots = [snap("a", "A"), snap("b", "B")];
    return { view };
  };

  it("has no active version until one is restored or saved", async () => {
    const { view } = await open();
    expect(view.activeVersion()).toBeUndefined();
  });

  it("restoring a version makes it active, after saving (and exporting) under the version being left", async () => {
    const { view } = await open();
    const seen: unknown[] = [];
    view.save = vi.fn(async () => void seen.push(view.activeVersion()));
    await view.restoreSnapshot("a");
    await view.restoreSnapshot("b");
    expect(seen).toEqual([undefined, { id: "a", name: "A" }]);
    expect(view.activeVersion()).toEqual({ id: "b", name: "B" });
    expect(view.snapshots.filter((s: { active?: boolean }) => s.active)).toHaveLength(1);
  });

  it("saving the canvas as a new version, or replacing one, makes it active", async () => {
    const { view } = await open();
    await view.saveSnapshot("C");
    expect(view.activeVersion()?.name).toBe("C");
    await view.replaceSnapshot("a");
    expect(view.activeVersion()?.name).toBe("A");
  });

  it("refuses a name that would export to another version's file", async () => {
    const { view } = await open();
    await expect(view.saveSnapshot("b")).rejects.toThrow(/same file as version "B"/);
    await expect(view.renameSnapshot("a", "B")).rejects.toThrow(/already exists/);
    await expect(view.renameSnapshot("a", "?")).rejects.toThrow(/no characters/);
    expect(fileSync.renameVersionExports).not.toHaveBeenCalled();
  });

  it("renaming a version renames its exports and keeps it active", async () => {
    const { view } = await open();
    await view.restoreSnapshot("a");
    await view.renameSnapshot("a", "Final");
    expect(fileSync.renameVersionExports).toHaveBeenCalledWith(expect.anything(), "d/board.md", expect.objectContaining({ id: "a", name: "Final" }), "A");
    expect(view.activeVersion()).toEqual({ id: "a", name: "Final" });
  });

  it("deleting the active version deletes its exports and leaves none active", async () => {
    const { view } = await open();
    await view.restoreSnapshot("a");
    await view.deleteSnapshot("a");
    expect(fileSync.removeVersionExports).toHaveBeenCalledWith(expect.anything(), "d/board.md", expect.objectContaining({ id: "a", name: "A" }));
    expect(view.activeVersion()).toBeUndefined();
  });
});
