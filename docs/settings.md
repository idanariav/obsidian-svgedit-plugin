# Settings

Open these from **Settings → Community plugins → Sketch Editor**. They control how
drawings open, how they look, and how they're exported.

Many settings come in three layers that build on each other:

1. **Global defaults** (the settings on this page)
2. **Folder overrides** (apply to drawings in a chosen folder)
3. **Per-file [frontmatter](frontmatter.md)** (applies to a single drawing)

Each layer overrides the one above it, so a single drawing can opt out of a folder
rule, and a folder can opt out of the global default. Folder overrides can be set to
**Inherit** to fall back to the global value.

---

## Open mode

### Open as Markdown by default

- **Values:** On / Off (default **Off**)
- When **Off**, drawings open directly in the SVG editor.
- When **On**, drawings open as a normal Markdown note instead. You can still switch
  to the editor anytime with the
  [Toggle drawing / markdown view](commands.md#toggle-drawing--markdown-view) command.

This only sets the **default** for newly opened files. Use it if you often want to
read the note text around a drawing without entering the editor.

---

## Appearance

### Editor theme

- **Values:** Match Obsidian / Light / Dark (default **Match Obsidian**)
- **Match Obsidian** makes the editor follow Obsidian's current light/dark mode.
- **Light** / **Dark** force a fixed theme for the editor regardless of Obsidian's
  appearance.

This only affects the editor's interface (toolbars, panels, canvas chrome) — it does
not change the colors in your actual drawing. Toggling the theme from inside the
editor updates this setting too, and the choice is remembered across files and
sessions.

### Editor UI mode (desktop) / Editor UI mode (mobile)

- **Values:** Desktop / Tablet / Mobile (view first); defaults **Desktop** on a
  computer and **Tablet** on a phone or tablet
- **Desktop** is the full editor with its toolbars and side panels.
- **Tablet** is a touch-first shell: a command bar with the drawing tools and a sheet
  of style controls that rises when something is selected.
- **Mobile (view first)** is for reading drawings and rough sketching on a phone.
  Every drawing opens **view-only**: one finger pans, two fingers pinch to zoom, and
  nothing in the drawing can change. Tap **Edit** for a bottom bar with Pan, Pencil
  and Text, a choice of colours and stroke widths, and Undo / Redo; **Done** goes
  back to viewing. With the Text tool, tap an existing text to edit it.

The first setting applies when Obsidian runs on a computer, the second on a phone or
tablet. Each takes effect on the next drawing opened.

### Smart snapping

- **Values:** On / Off (default **On**)
- Whether alignment and spacing guides are on when a drawing opens. The editor's
  **Smart snapping** toggle (View menu) still changes it for the open drawing; the
  next drawing opened starts from this setting again. The snapping options
  themselves live in the editor's **Grid & snapping** popover.

---

## Auto-export

The plugin can write companion image files next to your drawing automatically on
**every save**, so the rendered image is always available to embed in other notes.

### Export SVG on save

- **Values:** On / Off (default **On**)
- When On, a companion `.svg` file is written next to the drawing on each save.

### Export PNG on save

- **Values:** On / Off (default **On**)
- When On, a companion `.png` file is written next to the drawing on each save.

### Transparent PNG background

- **Values:** On / Off (default **Off**)
- When **On**, exported PNGs have a transparent background.
- When **Off**, a white background is painted behind the drawing.
- Applies to PNG only — SVG exports always keep their own background.

### Export region (frame name)

- **Values:** blank, or a frame name (default **blank**)
- **Blank** exports the whole canvas.
- Enter the name of a **frame** (a rectangle you draw with the editor's Frame tool
  to mark an export region) to crop all exports to that frame's bounds.
- If no frame with that name exists in a drawing, the whole canvas is exported
  instead.
- Frame rectangles themselves are **always stripped** from exports, so they never
  show up in the final image.

See [`svg-export-frame`](frontmatter.md#svg-export-frame) for setting this per-file.

### PNG scale

- **Values:** 0.5× / 1× / 2× / 4× (default **1×**)
- A pixel-density multiplier for exported PNGs. Higher values produce a larger,
  sharper image (good for retina displays or printing) at the cost of file size. SVG
  exports are unaffected — they're resolution-independent.

---

## Versions

### Automatic versions expire after (days)

Default: **30**. Automatic versions (saved by scripts, see the [scripting API](api.md))
older than this are removed the next time the drawing's versions are saved, or by
[Remove expired automatic versions](commands.md#manage-versions-across-the-vault--remove-expired-automatic-versions).
**0** keeps them until a drawing's 5 automatic slots are full. Versions you save yourself
never expire.

---

## File sync

### Keep companion files in sync

- **Values:** On / Off (default **Off**)
- When **On**, renaming or deleting a drawing automatically renames or deletes its
  companion `.svg` and `.png` files too, so they don't get left behind or go stale.
- When **Off**, companion files are left untouched when you move, rename, or delete a
  drawing.

---

## New drawing defaults

These apply to drawings created with the
[New SVG drawing](commands.md#new-svg-drawing) command.

### Canvas width / Canvas height

- **Values:** any positive number of pixels (defaults **800 × 600**)
- The starting canvas size for a new drawing. You can always resize the canvas later
  inside the editor.

### Drawings folder

- **Values:** a vault folder path, or blank (default **blank** = vault root)
- The default folder offered when you create a new drawing (for example `Drawings`).
  Leave it blank to default to the vault root.

---

## Folder overrides

Folder overrides let a whole folder of drawings behave differently from your global
defaults — without editing each file. Click **+ Add folder**, enter a vault-relative
folder path, and set any of:

- **Open as** — SVG editor, Markdown view, or Inherit.
- **Auto-export PNG** — Yes, No, or Inherit.
- **Transparent PNG background** — Yes, No, or Inherit.
- **Export region (frame name)** — a frame name, or blank to inherit.

Each option can be set to **Inherit** to fall back to the global default. When a
drawing sits in a folder that matches more than one override, the **most specific
(longest) matching path wins**.

Per-file [frontmatter](frontmatter.md) still takes priority over folder overrides.

---

## Export folder mappings

By default, companion `.svg` / `.png` files are written **right next to** the
drawing. Mappings let you send them somewhere else — useful for keeping source
drawings and rendered assets in separate folders.

Click **+ Add mapping** and set:

- **Source folder** — drawings in this folder (and its sub-folders) use the custom
  path.
- **Export folder** — where their companion files are written instead.
- **Mirror subfolders** (default **Off**) — keep the folders below the source
  folder. When off, every matching drawing exports directly into the export folder.

With mirroring on, one mapping covers a whole parent folder, including folders you
add later. For example, `content` → `visuals`:

| Drawing | Companion |
|---|---|
| `content/notes/a.md` | `visuals/notes/a.svg` |
| `content/claims/b.md` | `visuals/claims/b.svg` |
| `content/claims/2026/c.md` | `visuals/claims/2026/c.svg` |

Missing export folders are created automatically.

If a drawing matches more than one mapping, the **longest matching source path
wins**. Drawings that match no mapping export next to themselves as usual.

---

## Debug

### Debug logging

- **Values:** On / Off (default **Off**)
- When **On**, the plugin appends timestamped editor events (load, edit, save,
  export) to a log file, to help reconstruct what led up to a hard-to-reproduce
  bug. The log lives outside the vault, in this plugin's own folder — it isn't
  synced and never shows up in search.
- Turn it on, reproduce the issue, then use **Copy to clipboard** below to grab the
  log for a bug report. **Clear** empties it so a fresh session starts clean.
- Also shows the editor's visibility inspector, an overlay that flags selection
  boxes, path-node grips, or group-context dimming still rendered but no
  longer backed by the model — useful for the same kind of hard-to-reproduce
  visual bug. Toggling this setting updates any already-open drawing
  immediately, no reopen needed.

- The log names a drawing once, on a `file` line, when the lines after it start
  being about that drawing. **Copy this drawing's** (next to **Copy to
  clipboard**) copies only the lines about the drawing that is open.

### Keep debug log entries for (days)

- **Values:** a whole number of days (default **7**); **0** keeps every entry
- Entries older than this are removed from the debug log when the plugin loads
  and every hour while it is logging, so a log left on for weeks stays short
  and the moments around a bug are easy to find. The log is also capped in size
  (about 10 to 20 million characters, several hours of heavy drawing), whatever
  this is set to.
