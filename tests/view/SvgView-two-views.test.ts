/**
 * One drawing open in two tabs: whatever one saves (or anything else writes), the other must hold too, or its next
 * save puts the old drawing back over the file. A tab left behind overwrote a finished drawing this way (debug log
 * 2026-12-24): SvgView.onload() did not call super.onload(), so it never heard that its file had changed.
 */

import { describe, it, expect, vi } from "vitest";

const hoisted = vi.hoisted(() => {
  const instances: FakeSvgEditor[] = [];

  class FakeSvgEditor {
    svg = "";
    loads = 0;
    configObj = { pref: () => undefined };
    svgCanvas = {
      getSvgString: () => this.svg,
      svgCanvasToString: () => this.svg,
      getSvgOption: () => ({}) as { apply?: boolean },
      setSvgOption: () => {},
      getLoadReport: () => [],
      bind(): void {},
      modeEvent: new CustomEvent("modeChange"),
      getMode: () => "select",
      getToolLocked: () => false,
    };

    constructor(_container: HTMLElement) {
      instances.push(this);
    }
    setConfig(): void {}
    async init(): Promise<void> {}
    reloadUserData(): void {}
    async loadFromString(svg: string): Promise<void> {
      this.svg = svg;
      this.loads += 1;
    }
    setBackground(): void {}
  }

  return { FakeSvgEditor, instances };
});

vi.mock("svgedit-editor", () => ({ default: hoisted.FakeSvgEditor }));
vi.mock("../../src/export/exporter", () => ({ autoExport: async () => {} }));
vi.mock("../../src/data/drawingBackup", () => ({
  getBackup: async () => null, putBackup: async () => {}, deleteBackup: async () => {},
}));
vi.mock("../../src/data/frontmatter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/data/frontmatter")>()),
  resolveEffectiveSettings: () => ({}),
}));
vi.mock("../../src/data/lockedEmbeds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/data/lockedEmbeds")>()),
  refreshLockedEmbeds: async (_app: unknown, svg: string) => svg,
}));

const { SvgView } = await import("../../src/view/SvgView");
const { extractSvg, replaceSvg, extractSnapshots } = await import("../../src/data/SvgData");
const { modifyDrawingFile } = await import("../../src/drawingFile");

const svg = (fill: string) =>
  `<svg width="10" height="10" xmlns="http://www.w3.org/2000/svg"><g class="layer"><rect width="5" height="5" fill="${fill}"/></g></svg>`;
const note = (fill: string) => replaceSvg("---\nsketch-editor-plugin: parsed\n---\n\n# d", svg(fill), true);

function makeVault(initial: string) {
  const listeners: Array<(file: unknown) => Promise<void>> = [];
  const vault = {
    content: initial,
    on: (_name: string, f: (file: unknown) => Promise<void>) => { listeners.push(f); return {}; },
    read: async () => vault.content,
    cachedRead: async () => vault.content,
    modify: async (file: unknown, data: string) => {
      vault.content = data;
      for (const f of listeners.slice()) await f(file);
    },
  };
  return vault;
}

const plugin = {
  manifest: { version: "1.0.0" },
  settings: {
    editorTheme: "light", uiModeMobile: "standard", uiModeDesktop: "standard", autosaveSeconds: 0,
    compressDrawingData: true, paletteOverrides: {}, userShapes: {}, hotkeyOverrides: {}, favorites: [],
    classLibrary: [], canvasPresets: [], canvasLayouts: [], fontsFolder: "", debugLogging: false,
  },
  debugLog: { log: vi.fn() },
  saveSettings: async () => {},
  reloadUserDataInAllViews: () => {},
};

const file = { path: "d/two.md", basename: "two", extension: "md" };

/** Two tabs of one drawing that reads "#f00". */
async function openTwice() {
  hoisted.instances.length = 0;
  const vault = makeVault(note("#f00"));
  const app = { workspace: { on: () => ({}), getActiveViewOfType: () => null }, vault, metadataCache: {} };
  const open = async () => {
    const view = new SvgView({ app } as any, plugin as any) as any;
    view.file = file;
    await view.onload();
    view.lastSavedData = vault.content; // TextFileView's own file load
    view.data = vault.content;
    await view.setViewData(vault.content, true);
    return view;
  };
  const first = await open();
  const second = await open();
  const [firstEditor, secondEditor] = hoisted.instances;
  const draw = (view: any, editor: { svg: string }, fill: string) => {
    editor.svg = svg(fill);
    view.setDirty(true);
  };
  return { vault, first, second, firstEditor, secondEditor, draw };
}

describe("SvgView, one drawing in two tabs", () => {
  it("the tab left behind takes what the other saved, and closing it writes nothing older", async () => {
    const { vault, first, second, firstEditor, secondEditor, draw } = await openTwice();

    draw(second, secondEditor, "#0f0");
    await second.save();
    expect(firstEditor.svg).toContain("#0f0");

    await first.onClose();
    expect(extractSvg(vault.content)).toContain("#0f0");
  });

  it("a change to the note around the drawing keeps the canvas and survives the next save", async () => {
    const { vault, first, firstEditor, draw } = await openTwice();
    draw(first, firstEditor, "#00f");
    await first.save();
    const loads = firstEditor.loads;

    await vault.modify(file, vault.content.replace("# d", "# renamed heading"));

    expect(firstEditor.loads).toBe(loads); // no reload: the undo history stays
    draw(first, firstEditor, "#ff0");
    await first.save();
    expect(vault.content).toContain("# renamed heading");
    expect(extractSvg(vault.content)).toContain("#ff0");
  });

  it("unsaved edits are kept as a version when something else changes the drawing", async () => {
    const { vault, first, firstEditor, draw } = await openTwice();
    draw(first, firstEditor, "#00f"); // not saved

    await vault.modify(file, replaceSvg(vault.content, svg("#123456"), true));
    await vi.waitFor(() => expect(extractSnapshots(vault.content)).toHaveLength(1));

    expect(firstEditor.svg).toContain("#123456");
    expect(extractSvg(vault.content)).toContain("#123456");
    expect(extractSnapshots(vault.content)[0].svg).toContain("#00f");
  });

  it("a tab that only reloaded never writes its own serialization of the drawing over the other's", async () => {
    const { vault, first, second, firstEditor, secondEditor, draw } = await openTwice();
    // the two editors write the same drawing differently
    firstEditor.svgCanvas.getSvgString = () => firstEditor.svg.replace("<g ", "<g  ");
    draw(second, secondEditor, "#0f0");
    await second.save();
    const written = vault.content;

    await first.save();
    await first.onClose();

    expect(vault.content).toBe(written);
  });

  it("an API edit of an open drawing reaches every tab, with no version for edits nobody made", async () => {
    const { vault, first, second, firstEditor, secondEditor } = await openTwice();
    const app = { ...first.app, workspace: { getLeavesOfType: () => [{ view: first }, { view: second }] } };

    await modifyDrawingFile(app as any, file as any, (content) => replaceSvg(content, svg("#0ff"), true));

    expect(firstEditor.svg).toContain("#0ff");
    expect(secondEditor.svg).toContain("#0ff");
    expect(extractSvg(vault.content)).toContain("#0ff");
    expect(extractSnapshots(vault.content)).toHaveLength(0);
  });

  it("two changes in a row leave the newest drawing, and the unsaved edits still kept", async () => {
    const { vault, first, firstEditor, draw } = await openTwice();
    draw(first, firstEditor, "#00f");

    await Promise.all([
      vault.modify(file, replaceSvg(vault.content, svg("#111111"), true)),
      vault.modify(file, replaceSvg(vault.content, svg("#222222"), true)),
    ]);
    await vi.waitFor(() => expect(extractSnapshots(vault.content)).toHaveLength(1));

    expect(firstEditor.svg).toContain("#222222");
    expect(extractSvg(vault.content)).toContain("#222222");
    expect(extractSnapshots(vault.content)[0].svg).toContain("#00f");
  });
});
