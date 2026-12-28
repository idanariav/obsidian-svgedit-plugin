import { describe, it, expect, vi } from "vitest";
import { exportDrawing, getCompanionPath } from "../../src/export/exporter";

vi.mock("../../src/export/raster", () => ({ svgToPngArrayBuffer: async () => new ArrayBuffer(1) }));
vi.mock("../../src/data/lockedEmbeds", () => ({ bakeExternalEmbedsForExport: async (_a: unknown, s: string) => s }));

const svg = (...names: string[]) =>
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
  names.map((n, i) => `<rect data-frame="1" id="f${i}" x="${i * 10}" y="0" width="10" height="10"><title>${n}</title></rect>`).join("") +
  "</svg>";

function setup() {
  const files = new Map<string, unknown>();
  const app = {
    vault: {
      createFolder: async () => {},
      adapter: {
        write: async (p: string, d: string) => void files.set(p, d),
        writeBinary: async (p: string, d: ArrayBuffer) => void files.set(p, d),
        exists: async (p: string) => files.has(p) || [...files.keys()].some((k) => k.startsWith(p + "/")),
        list: async (dir: string) => ({ files: [...files.keys()].filter((p) => p.startsWith(dir + "/")), folders: [] }),
        readBinary: async (p: string) => files.get(p) as ArrayBuffer,
        remove: async (p: string) => void files.delete(p),
      },
    },
  } as never;
  const settings = { exportFolderMappings: [], pngScale: 1, frameExportManifest: {}, fontsFolder: "fonts" } as never;
  const file = { path: "d/board.md" } as never;
  const effective = (exportFrame: string | string[]) =>
    ({ exportFrame, transparentBackground: false }) as never;
  return { files, app, settings, file, effective };
}

describe("exportDrawing — per-frame files", () => {
  it("writes one file per frame and deletes the file of a removed/renamed frame", async () => {
    const { files, app, settings, file, effective } = setup();
    const save = vi.fn(async () => {});
    const run = (s: string, spec = "all-frames") =>
      exportDrawing(app, file, s, settings, effective(spec), { svg: true, png: false }, "#fff", save);

    await run(svg("A", "B"));
    expect([...files.keys()].sort()).toEqual(["d/board-A.svg", "d/board-B.svg"]);

    await run(svg("A", "C")); // B renamed to C
    expect([...files.keys()].sort()).toEqual(["d/board-A.svg", "d/board-C.svg"]);
    expect(settings.frameExportManifest["d/board.md"]).toEqual(["d/board-A.svg", "d/board-C.svg"]);
  });

  it("does not write the canvas for all-frames, but does for all-frames-inc-canvas", async () => {
    const { files, app, settings, file, effective } = setup();
    const run = (spec: string) =>
      exportDrawing(app, file, svg("A"), settings, effective(spec), { svg: true, png: false });
    await run("all-frames");
    expect(files.has("d/board.svg")).toBe(false);
    await run("all-frames-inc-canvas");
    expect(files.has("d/board.svg")).toBe(true);
  });

  it("removes recorded frame files when switching back to whole-canvas, and leaves the other format alone", async () => {
    const { files, app, settings, file, effective } = setup();
    await exportDrawing(app, file, svg("A"), settings, effective("all-frames"), { svg: true, png: true });
    expect(files.has("d/board-A.png")).toBe(true);

    await exportDrawing(app, file, svg("A"), settings, effective(""), { svg: true, png: false });
    expect(files.has("d/board-A.svg")).toBe(false); // svg stale, removed
    expect(files.has("d/board-A.png")).toBe(true); // png not exported this run, untouched
  });

  it("never deletes files it did not record", async () => {
    const { files, app, settings, file, effective } = setup();
    files.set("d/board-notes.svg", "user file");
    await exportDrawing(app, file, svg("A"), settings, effective("all-frames"), { svg: true, png: false });
    expect(files.has("d/board-notes.svg")).toBe(true);
  });
});

describe("exportDrawing — active version", () => {
  it("suffixes every file with the version and leaves the other version's files alone", async () => {
    const { files, app, settings, file, effective } = setup();
    const a = { id: "va", name: "Draft A" };
    const b = { id: "vb", name: "B" };
    const run = (version: { id: string; name: string }, spec = "") =>
      exportDrawing(app, file, svg("F"), settings, effective(spec), { svg: true, png: true }, "#fff", async () => {}, version);

    await run(a);
    await run(b, "all-frames-inc-canvas");
    expect([...files.keys()].sort()).toEqual([
      "d/board-B-F.png", "d/board-B-F.svg", "d/board-B.png", "d/board-B.svg",
      "d/board-Draft-A.png", "d/board-Draft-A.svg",
    ]);
    expect(settings.frameExportManifest).toEqual({
      "d/board.md::va": ["d/board-Draft-A.svg", "d/board-Draft-A.png"],
      "d/board.md::vb": ["d/board-B-F.svg", "d/board-B-F.png", "d/board-B.svg", "d/board-B.png"],
    });

    await run(b); // b's frame files go stale; a's files are untouched
    expect(files.has("d/board-B-F.svg")).toBe(false);
    expect(files.has("d/board-Draft-A.svg")).toBe(true);
  });

  it("exports the plain companion when no version is active", async () => {
    const { files, app, settings, file, effective } = setup();
    await exportDrawing(app, file, svg(), settings, effective(""), { svg: true, png: false });
    expect([...files.keys()]).toEqual(["d/board.svg"]);
  });
});

describe("exportDrawing — fonts", () => {
  it("embeds the vault fonts the drawing's text uses, so exports outside the editor keep them", async () => {
    const { files, app, settings, file, effective } = setup();
    files.set("fonts/Architects Daughter.woff2", new Uint8Array([1, 2, 3]).buffer);
    files.set("fonts/Unused.woff2", new Uint8Array([4]).buffer);
    const s = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text font-family="Architects Daughter">hi</text></svg>';
    await exportDrawing(app, file, s, settings, effective(""), { svg: true, png: false });
    const out = files.get("d/board.svg") as string;
    expect(out).toContain('@font-face{font-family:"Architects Daughter";src:url(data:font/woff2;base64,AQID)');
    expect(out).not.toContain("Unused");
  });
});

describe("drawingPathForExport", () => {
  it("finds the drawing a recorded version or frame export belongs to", async () => {
    const { drawingPathForExport } = await import("../../src/export/exporter");
    const manifest = { "d/board.md": ["d/board-F.png"], "d/board.md::va": ["d/board-A.png"] };
    expect(drawingPathForExport(manifest, "d/board-A.png")).toBe("d/board.md");
    expect(drawingPathForExport(manifest, "d/board-F.png")).toBe("d/board.md");
    expect(drawingPathForExport(manifest, "d/other.png")).toBeNull();
  });
});

describe("getCompanionPath — mirrored subfolders", () => {
  const settings = {
    exportFolderMappings: [
      { sourceFolder: "content", exportFolder: "visuals", mirrorSubfolders: true },
      { sourceFolder: "content/special", exportFolder: "elsewhere" },
    ],
  } as never;
  const path = (source: string) => getCompanionPath(source, "svg", settings);

  it("keeps the folders below the source folder", () => {
    expect(path("content/notes/a.md")).toBe("visuals/notes/a.svg");
    expect(path("content/claims/2026/b.md")).toBe("visuals/claims/2026/b.svg");
    expect(path("content/c.md")).toBe("visuals/c.svg");
  });

  it("lets a longer mapping override the parent one", () => {
    expect(path("content/special/deep/d.md")).toBe("elsewhere/d.svg");
  });

  it("creates the missing export folders before writing", async () => {
    const { app, file, effective } = setup();
    const createFolder = vi.fn(async () => {});
    (app as { vault: { createFolder: unknown } }).vault.createFolder = createFolder;
    const s = { ...(settings as object), frameExportManifest: {}, fontsFolder: "fonts" } as never;
    (file as { path: string }).path = "content/notes/a.md";
    await exportDrawing(app, file, svg(), s, effective(""), { svg: true, png: false });
    expect(createFolder.mock.calls).toEqual([["visuals"], ["visuals/notes"]]);
  });
});
