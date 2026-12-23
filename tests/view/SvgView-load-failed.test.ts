/**
 * A drawing the editor cannot load must never be written over: the canvas still holds something else (blank, or the
 * previous drawing). Same fake-editor harness as SvgView-load-removed.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { extractSvg, replaceSnapshots, replaceSvg } from "../../src/data/SvgData";

const hoisted = vi.hoisted(() => {
  const instances: FakeSvgEditor[] = [];

  class FakeSvgEditor {
    configObj = { pref: () => undefined };
    svgCanvas = {
      getSvgString: () => "<svg id=\"canvas\"/>",
      svgCanvasToString: () => "",
      getSvgOption: () => ({}) as { apply?: boolean },
      setSvgOption: () => {},
      getLoadReport: () => FakeSvgEditor.removed,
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
    /** What the next loads report as removed. */
    static removed: unknown[] = [];
    async loadFromString(svg: string): Promise<void> {
      if (svg.includes("BROKEN")) throw new Error("Error loading SVG");
    }
    setBackground(): void {}
  }

  return { FakeSvgEditor, instances };
});

vi.mock("svgedit-editor", () => ({ default: hoisted.FakeSvgEditor }));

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

const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${body}</svg>`;
const GOOD = svg("<rect/>");
const file = (content: string) => replaceSvg("", content, false);
const version = { id: "v", name: "V", createdAt: "2026-01-01T00:00:00Z", svg: GOOD };

const UNREADABLE: Array<[string, string]> = [
  ["SVG the editor refuses", file(svg("BROKEN"))],
  ["a compressed block that does not decompress", file(GOOD).replace(/```svg\n[\s\S]*?\n```/, "```compressed-svg\n\n```")],
  ["a block cut off before its end", file(GOOD).split("</svg>")[0]],
];

describe("SvgView drawing that fails to load", () => {
  const open = async (data: string, beforeInit = false) => {
    const view = new SvgView({ app: makeFakeApp() } as any, makeFakePlugin() as any) as any;
    view.file = { path: "d/board.md", basename: "board" };
    // As in Obsidian, onload runs first; `beforeInit` delivers the file while the editor is still initialising.
    const loading = view.onload();
    if (!beforeInit) await loading;
    view.clear();
    await view.setViewData(data, true);
    await loading;
    return view;
  };
  const failPanel = (view: any) => view.contentEl.querySelector(".svg-plugin-load-failed");

  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

  describe.each(UNREADABLE)("%s", (_label, data) => {
    it.each([false, true])("leaves the file as it is and says so (before init: %s)", async (beforeInit) => {
      const view = await open(data, beforeInit);
      expect(view.getViewData()).toBe(data);
      expect(view.getSvgString()).toBeNull();
      expect(view.currentSvg()).toBeNull();
      expect(failPanel(view)).not.toBeNull();
      await expect(view.insertSvgFragment("<rect/>")).rejects.toThrow(/could not be opened/);
      await view.saveSnapshot("New");
      expect(view.listSnapshots()).toEqual([]);
    });
  });

  it("a later load that succeeds clears the failure", async () => {
    const view = await open(file(svg("BROKEN")));
    view.clear();
    await view.setViewData(file(GOOD), true);
    expect(failPanel(view)).toBeNull();
    expect(view.getSvgString()).not.toBeNull();
  });

  it("a failed reload of a loaded drawing stops writes too", async () => {
    const view = await open(file(GOOD));
    const data = file(svg("BROKEN"));
    await view.setViewData(data, false);
    expect(view.getViewData()).toBe(data);
  });

  it("restoring a version recovers the drawing", async () => {
    const view = await open(replaceSnapshots(file(svg("BROKEN")), [version], false));
    await view.restoreSnapshot("v");
    expect(failPanel(view)).toBeNull();
    expect(extractSvg(view.getViewData())).toContain('id="canvas"');
  });

  it("a version that fails to load changes nothing", async () => {
    const view = await open(replaceSnapshots(file(GOOD), [{ ...version, svg: svg("BROKEN") }], false));
    view.save = vi.fn(async () => {});
    await view.restoreSnapshot("v");
    expect(view.activeVersion()).toBeUndefined();
    expect(view.svgDirty).toBe(false);
    expect(failPanel(view)).toBeNull();
  });
});
