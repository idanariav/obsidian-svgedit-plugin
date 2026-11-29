import type { App, TFile } from "obsidian";
import { VIEW_TYPE_SVG } from "./constants";
import type { SvgView } from "./view/SvgView";

/**
 * Edit a drawing file safely whether or not it's open. Flushes an open editor
 * first, so its unsaved edits aren't lost; it is reloaded with the new content
 * afterwards, since an open view doesn't pick up an external modify and would
 * write its stale canvas back on close. `edit` returning null means "no change"
 * and skips the write.
 *
 * `SvgView` is imported as a type only (every VIEW_TYPE_SVG leaf holds one), so
 * callers like fileSync.ts don't pull the editor view in at runtime.
 */
export async function modifyDrawingFile(
  app: App,
  file: TFile,
  edit: (content: string) => string | null,
): Promise<void> {
  const open = app.workspace.getLeavesOfType(VIEW_TYPE_SVG)
    .map((leaf) => leaf.view as SvgView)
    // A not-yet-loaded (deferred) tab has the view type but none of SvgView's
    // methods — skip it, as the old `instanceof SvgView` check did.
    .filter((v) => v.file?.path === file.path && typeof v.setViewData === "function");
  for (const view of open) await view.save();
  const next = edit(await app.vault.read(file));
  if (next === null) return;
  await app.vault.modify(file, next);
  for (const view of open) {
    view.data = next;
    await view.setViewData(next, false);
  }
}
