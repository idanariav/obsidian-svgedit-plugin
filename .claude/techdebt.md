# Tech Debt / Future Work

Running log of deferred refactors, follow-ups, and "do it properly later"
items surfaced during work sessions but intentionally **not** scheduled or
executed at the time. This is a reference backlog, not a roadmap — nothing
here should be picked up unless explicitly requested in a future session.

When adding an entry: say what it is, why it wasn't done now, and roughly
how big/risky it is. When an item is finally addressed, delete its entry
(git history keeps the record).

---

## Editor command picker: commands that need parameters, and the outside bridge

Built 2026-10-12 (1.0.48): the palette entry "Run editor command…" (`src/modals/EditorCommandModal.ts`, logic in
`src/editorCommands/items.ts`) lists every non-`interactive` command of the active drawing — greyed with
`disabledReason` when unavailable, sorted after the ones that work — and `plugin.editorCommands(view?)` /
`SvgView.editorCommands()` expose `{ list, run }`. Decision kept: no palette entry per command (~150 would bury the
plugin's own), no Obsidian hotkeys per command (the editor has its own Hotkey Manager).

Left open:
- Parameter prompt (`EditorCommandParamsModal`, 2026-10-15): a command with `params` opens a form (text / toggle / dropdown) before
  running. Editor commands declare `params` now (`transparency_blend_mode`'s mode, a dropdown), but the form is covered by
  unit tests with fake commands only and has not been tried with a real one inside Obsidian.
- No LLM / CLI / MCP bridge yet; `plugin.editorCommands()` is the seam for one. Not planned until someone wants to attach an LLM.
- Verified by unit tests against a fake editor only; the picker has not been driven inside Obsidian.

## Version-named exports: places that still assume `drawing.png`

Built 2026-12-12: with an active version (`DrawingSnapshot.active`) a drawing exports as `drawing-<version>.png`, recorded in
`frameExportManifest` under `<path>::<version id>` so version rename/delete and drawing rename/delete carry the files
(`renameVersionExports` / `removeVersionExports` in `src/fileSync.ts`). The embed click handler finds a version image's drawing
through `drawingPathForExport`. Not yet version-aware, all small:
- The import picker (`hasCompanionMd` / `drawingSourceFor` in `src/modals/vaultImage.ts`) only knows the sibling `<stem>.md`, so a
  version image is offered and imported as a plain image instead of as its drawing. Fix: fall back to `drawingPathForExport`.
- Layout picker thumbnails (`layoutLibrary.thumbnailFor`) look for the plain companion; a layout drawing with an active version
  shows no thumbnail.
- A one-off ExportModal frame export of a version (`drawing-<version>-<frame>.png`) isn't recorded, so a version rename/delete
  leaves it behind (its whole-canvas one-off export is handled: `versionExportPaths` also checks the plain version companions).
