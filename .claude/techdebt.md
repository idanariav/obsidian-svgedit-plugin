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

## Drawing rename leaves one-off version exports behind

Images written by the Export dialog for a version (`drawing-<version>.png`, `drawing-<version>-<frame>.png`) aren't recorded in
`frameExportManifest`. Version rename / delete find them by name (`versionExportPaths`, `src/fileSync.ts`), but renaming or
deleting the whole drawing only moves the recorded files and the plain companions. Small.

## Deleting an open drawing bypasses Obsidian's own handler

`SvgView.onDelete` is an empty override: `fileSync.ts` (`closeLeavesForDeletedFile`) marks the view and detaches its
tab. That workaround dates from when `SvgView.onload()` skipped `super.onload()`, so Obsidian never closed the tab
itself. Dropping it for `FileView.onDelete` would give the native behaviour (go back in the tab's history), but that
reuses the view, so `fileDeleted` would have to be reset on the next load, and it needs checking in the running app.

## A change that lands while a drawing is being written is not reloaded

Obsidian's `TextFileView.onModify` ignores `modify` while the view's own write is in flight. A second writer in those
milliseconds (a sync) is not put on the canvas until the file changes again, and the next save of this view replaces it.

