// When Obsidian Sync (or any external edit) rewrites data.json, the plugin must adopt the new file before its next save,
// or it writes its stale startup copy back over it (a shape added on another laptop reverted a vault-wide link repair).
import { describe, it, expect, vi } from "vitest";

vi.mock("svgedit-editor", () => ({ default: class {} }));
const { default: SvgPlugin } = await import("../../src/main");

describe("SvgPlugin.onExternalSettingsChange", () => {
  it("reloads data.json and refreshes everything holding a copy, so the next save keeps the external change", async () => {
    let disk: unknown = { userShapes: { categories: ["object"], shapes: { object: { Book: { linkedFile: "Book (framework)" } } } } };
    const plugin = Object.create(SvgPlugin.prototype) as InstanceType<typeof SvgPlugin>;
    Object.assign(plugin, {
      loadData: vi.fn(async () => structuredClone(disk)),
      saveData: vi.fn(async (d: unknown) => { disk = structuredClone(d); }),
      reloadUserDataInAllViews: vi.fn(),
      refreshOpenEditorThemes: vi.fn(),
      layoutLibrary: { rebuild: vi.fn(async () => {}) },
    });
    await plugin.loadSettings();

    // another device repaired the link and Sync replaced data.json
    disk = { userShapes: { categories: ["object"], shapes: { object: { Book: { linkedFile: "Book (motif)" } } } } };
    await plugin.onExternalSettingsChange();
    await plugin.saveSettings();

    const shapes = (disk as { userShapes: { shapes: Record<string, Record<string, { linkedFile: string }>> } }).userShapes.shapes;
    expect(shapes.object.Book.linkedFile).toBe("Book (motif)");
    expect(plugin.reloadUserDataInAllViews).toHaveBeenCalled();
    expect(plugin.refreshOpenEditorThemes).toHaveBeenCalled();
    expect(plugin.layoutLibrary.rebuild).toHaveBeenCalled();
  });
});
