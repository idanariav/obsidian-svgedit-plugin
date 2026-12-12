# Scripting API

The plugin exposes a small headless API for scripts and agents, so a drawing can be
read, rewritten and exported without opening it in the editor:

```js
const api = app.plugins.plugins["obsidian-svg-plugin"].api;
```

From a terminal, reach it through the [Obsidian CLI](https://help.obsidian.md/cli)'s
`obsidian eval` (Obsidian must be running).

| Method | What it does |
|---|---|
| `readDrawing(path)` | The drawing's stored SVG, or `null` when the file has none. Returned as saved, including the plugin's bookkeeping attributes on the root `<svg>` (canvas background, plugin version). |
| `writeDrawing(path, svg, { snapshot?, auto? })` | Replaces the drawing's SVG and then runs the file's auto-export, the same as a save in the editor (companions and frame files follow its [export settings](settings.md)). `snapshot: "<name>"` first saves the current drawing as a [version](commands.md) with that name, replacing an existing version of the same name. Add `auto: true` to make it an automatic version (see below); a manual one throws when the drawing's 5 manual slots are full. An open editor showing the file is flushed first and then reloaded with the new content. |
| `saveVersion(path, name, svg, { auto? })` | Saves `svg` as a [version](commands.md) named `name` (replacing an existing version of the same name) without changing the live drawing, its active version or running its export, e.g. to offer a suggested revision the user can restore. Same `auto` option and limit as above. A new name that would export to the same file as another version's (`"Draft A"` and `"draft-a"`) throws. |
| `listVersions(path)` | The drawing's versions, in list order: `{ name, createdAt, auto, expired }[]` (`createdAt` is an ISO timestamp). |
| `readVersion(path, name)` | The SVG saved as version `name`, or `null` when there is none. |
| `deleteVersion(path, name)` | Removes version `name` and deletes its exported images. Resolves `false` when the drawing has no such version. |
| `listAllVersions(name?)` | Every drawing's versions as `{ path, name, createdAt, auto, expired }[]`, or only those named `name`. |
| `deleteVersionEverywhere(name)` | Removes version `name` from every drawing; resolves the paths of the drawings it changed. |
| `pruneExpiredVersions()` | Removes expired automatic versions from every drawing; resolves how many it removed. |
| `exportDrawing(path)` | Runs the file's auto-export on its stored drawing, without changing it. When the drawing has an [active version](commands.md#manage-drawing-versions--save-drawing-version--save-drawing-version-as), the files carry its name (`drawing-<version>.png`). |
| `exportDrawings(folder?)` | Runs `exportDrawing` on every drawing in `folder` and its subfolders, or in the whole vault. Resolves `{ exported: string[], failed: { path, error }[] }`; one failure doesn't stop the rest. |

### Automatic versions

A backup a script takes before rewriting a drawing should usually be saved with
`auto: true`. Automatic versions have their own 5 slots per drawing, so a scripted save
never fails because the user's slots are full; when the automatic slots are full, the
oldest automatic version is replaced. They're removed after the days set in
[Automatic versions expire after](settings.md#automatic-versions-expire-after-days)
(default 30): every call above that saves a drawing's versions drops its expired ones,
and `pruneExpiredVersions()` cleans up the rest. Versions saved without `auto` are never
removed automatically.

```js
await api.writeDrawing(path, svg, { snapshot: "Before part layers", auto: true });
```

`path` is vault-relative (e.g. `Content/Frameworks/Boat (framework).md`). All of them
return promises. `obsidian eval` drops the result of slow async work, so for anything
that takes more than a moment, store the result on `window` and read it with a second eval.

```bash
obsidian eval code='(async()=>{const a=app.plugins.plugins["obsidian-svg-plugin"].api;
  window.__svg=await a.readDrawing("Content/Frameworks/Boat (framework).md")})()'
obsidian eval code='window.__svg.length'
```
