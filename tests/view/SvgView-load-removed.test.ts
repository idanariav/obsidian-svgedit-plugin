/**
 * A load that drops content (svgCanvas.getLoadReport()) keeps the file's original drawing as a version before anything
 * can write the drawing back: closing a tab saves even when nothing was edited. Same fake-editor harness as
 * SvgView-dirty.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { extractSnapshots, replaceSnapshots, replaceSvg } from "../../src/data/SvgData";

const hoisted = vi.hoisted(() => {
  const instances: FakeSvgEditor[] = [];

  class FakeSvgEditor {
    configObj = { pref: () => undefined };
    svgCanvas = {
      getSvgString: () => "",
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
    async loadFromString(): Promise<void> {}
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
const removed = [{ kind: "element", name: "script", count: 1 }];
const ORIGINAL = svg("<script>1</script><rect/>");
const file = (content: string) => replaceSvg("", content, false);

describe("SvgView content removed on load", () => {
  beforeEach(() => { hoisted.FakeSvgEditor.removed = []; });

  const open = async (data: string, beforeInit = false) => {
    hoisted.instances.length = 0;
    const view = new SvgView({ app: makeFakeApp() } as any, makeFakePlugin() as any) as any;
    view.file = { path: "d/board.md", basename: "board" };
    if (!beforeInit) await view.onload();
    view.clear();
    await view.setViewData(data, true);
    if (beforeInit) await view.onload();
    return view;
  };

  it.each([false, true])("keeps the original as a version that the next write carries (before init: %s)", async (beforeInit) => {
    hoisted.FakeSvgEditor.removed = removed;
    const view = await open(file(ORIGINAL), beforeInit);
    const [kept, ...others] = extractSnapshots(view.getViewData());
    expect(others).toHaveLength(0);
    expect(kept).toMatchObject({ name: "Original", original: true, svg: ORIGINAL });
    expect(kept.active).toBeUndefined();
  });

  it("keeps nothing when the load removed nothing", async () => {
    const view = await open(file(ORIGINAL));
    expect(view.listSnapshots()).toEqual([]);
  });

  it("does not keep the same original twice", async () => {
    hoisted.FakeSvgEditor.removed = removed;
    const first = await open(file(ORIGINAL));
    // the same drawing again, its copy already in the file (e.g. the original pasted back through "Edit as Markdown")
    const again = await open(replaceSnapshots(file(ORIGINAL), first.listSnapshots(), false));
    expect(again.listSnapshots()).toHaveLength(1);
  });
});
