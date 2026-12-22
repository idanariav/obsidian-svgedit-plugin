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

## A drawing that lost content on load is written back without a copy (2026-12-22)

The fork now says what a load dropped: `svgCanvas.getLoadReport()` / the `contentRemoved` event (`hostApi.d.ts`, needs the
next fork release). The plugin should keep the original (a saved version, `activate` / snapshots) before its first write when the
report is not empty: `SvgView.runTeardown` saves on closing a tab even when nothing was edited, so opening is enough to
lose it. Small.
