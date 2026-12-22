import { describe, it, expect } from "vitest";
import { TFile } from "obsidian";
import { activeVersionImages } from "../../src/modals/vaultImage";
import { createDrawingTemplate, replaceSnapshots } from "../../src/data/SvgData";

const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
const version = (id: string, name: string, active?: boolean) => ({ id, name, createdAt: "2026-01-01T00:00:00.000Z", svg, active });

describe("activeVersionImages", () => {
  it("maps only the active version's whole-canvas images to their drawing", async () => {
    const drawing = Object.assign(new TFile(), { path: "d/board.md", extension: "md" });
    const content = replaceSnapshots(createDrawingTemplate(false, svg), [version("v1", "Old"), version("v2", "New", true)], false);
    const app = {
      vault: { getAbstractFileByPath: (p: string) => (p === drawing.path ? drawing : null), cachedRead: async () => content },
      metadataCache: { getFileCache: () => ({ frontmatter: { "sketch-editor-plugin": "parsed" } }) },
    };
    const settings = {
      exportFolderMappings: [],
      frameExportManifest: {
        "d/board.md": ["d/board-hero.png"],
        "d/board.md::v1": ["d/board-Old.png"],
        "d/board.md::v2": ["d/board-New.png", "d/board-New-hero.png"],
        "d/gone.md::v3": ["d/gone-x.png"],
      },
    };
    const images = await activeVersionImages(app as never, settings as never);
    expect([...images]).toEqual([["d/board-New.png", drawing]]);
  });
});
