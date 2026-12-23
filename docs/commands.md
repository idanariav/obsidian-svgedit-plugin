# Commands

These commands are available from Obsidian's Command Palette (`Ctrl/Cmd + P`). Some
only appear when they make sense — for example, the export commands only show up
while you have an SVG drawing open.

There is also a **ribbon icon** in the left sidebar ("New SVG drawing") that does the
same thing as the *New SVG drawing* command.

---

## New SVG drawing

Creates a brand-new drawing. A dialog asks you where to save it (pre-filled with
your configured [Drawings folder](settings.md#drawings-folder)) and what to name it.
The new file opens straight into the SVG editor with a blank canvas at your
[default canvas size](settings.md#canvas-width--canvas-height).

Use this whenever you want to start drawing from scratch.

---

## Run editor command…

Opens a searchable list of every editing action the editor offers for the **open
drawing** — align, distribute, boolean path operations, tools, and so on — so you can
run one without hunting for its button. This command only appears while a drawing is
open.

Type any words from a command's name or group (`align left`, `path union`). Each line
shows the command's group and its shortcut. Commands that cannot run right now (for
example *Union* with nothing selected) are greyed out, listed last, and say why;
choosing one shows that reason instead of running it. Commands that open a dialog or
file picker are not listed — use the editor's own buttons for those.

---

## Convert note to SVG drawing

Turns the **currently open Markdown note** into an SVG drawing. This command only
appears when the active file is a normal Markdown note that isn't already a drawing.

It does three things:

- Marks the note as an SVG drawing (so the plugin knows to open it in the editor).
- Adds an empty drawing canvas to the note if it doesn't have one yet.
- Adds an `svg` tag to the note.

Handy when you started typing notes and decide you'd rather sketch instead, or want
to attach a drawing to an existing note.

---

## Insert file from vault into drawing

While editing a drawing, this lets you pick an image (or other supported file) from
your vault and drop it into the canvas. Only available when an SVG editor is the
active view.

When you pick an image you also choose an import **mode**:

- **Unlocked** — a frozen snapshot that never changes.
- **Locked** — re-rendered from the source each time you reopen or save the drawing,
  so editing the source updates every locked copy.

Either way the drawing keeps a backlink to the source (see *Linking vault files into a
drawing* in the README). Non-image files are inserted as a `[[wikilink]]` instead.

Use it to trace over a screenshot, build a diagram on top of a reference image, or
combine existing assets into one drawing.

---

## Toggle drawing / markdown view

Flips the current file between the **SVG editor** and the **raw Markdown source**.
Only available when the open file is an SVG drawing.

- **Editor → Markdown:** your drawing is saved first, then you see the underlying
  Markdown (useful for editing note text, frontmatter, or inspecting the raw SVG).
- **Markdown → Editor:** switches back to the visual editor.

This is a one-time switch for the current file. It does **not** change which view a
drawing opens in by default — that's controlled by the
[Open as Markdown](settings.md#open-as-markdown-by-default) setting and the
[`svg-open-md`](frontmatter.md#svg-open-md) frontmatter field.

---

## Export drawing…

Opens an interactive export dialog. This is the most flexible way to export, letting
you choose everything for a single export without changing any settings:

- **Format** — PNG or SVG.
- **Transparent background** — for PNG exports (SVG keeps its own background).
- **Region** — export the **whole canvas**, or just a single
  [frame](frontmatter.md#svg-export-frame) you've drawn. The region list only shows
  frames that actually exist in the drawing.

When you export a specific frame, it's written to a **separate file** named after the
drawing plus the frame name (for example `diagram-hero-shot.png`). That way it never
clobbers the normal companion file that auto-export keeps up to date.

### Export all frames

Writes **every frame** as its own file (`<drawing>-<frame-name>.png`), whatever the
file's [export-frame](frontmatter.md#sketch-editor-export-frame) setting says. Formats
follow the file's auto-export settings (PNG if none are enabled). The whole canvas is
not written, and per-frame files left over from deleted or renamed frames are removed.

Only available when a drawing is open.

---

## Export drawing as SVG / Export drawing as PNG

Two quick, one-click export commands that skip the dialog. They use the drawing's
**effective settings** — meaning whatever you've configured globally, per-folder, or
in the file's frontmatter for transparency and export region.

Use these when you've already set up how a drawing should export and just want to
trigger it on demand. For a one-off with different options, use *Export drawing…*
instead.

---

## Manage drawing versions… / Save drawing version / Save drawing version as…

Drawing versioning lets you save up to **5 snapshots** of a drawing, freely switch the
live canvas between them, and export any one of them — handy when you're debating how
to style or organize a drawing and want to compare a few candidates before settling on
a "final" version. Also reachable via the history-icon button in the drawing's topbar.

- **Original** versions are saved for you. When a drawing holds content the editor
  cannot keep (a script, an unsupported element or attribute, an outside link), opening
  it removes that content and the drawing as it was is kept as a version named
  "Original". These don't count toward the 5 and never expire; a drawing holds at most 3.
  Restoring one removes the same content again, so use **Edit as Markdown** to get at it.
- **Manage drawing versions…** opens a list of the drawing's saved versions. Each one
  has **Restore** (loads it into the canvas, replacing the current content — your
  in-progress edits are saved first so nothing is lost), **Rename**, **Replace with
  current** (overwrite that slot with what's on the canvas now), **Export** (export
  that version directly, without restoring it first), and **Delete**. Below the list,
  type a name and press **Save** (or Enter) to save the current canvas as a brand-new
  version under that name; leave it blank for the default name.
- **Compare** (on each version) opens a comparison window, with the current drawing on
  one side and that version on the other; either side can be switched to any saved
  version. **Side by side** shows them next to each other (stacked on a phone);
  **Overlay** puts B on top of A at one scale, with a B-opacity slider or **Blink**
  to flip between them, which shows small moves and size changes side by side hides.
  **Comments** shows or hides comment layers (always left out of exports). Each saved
  version has a **Restore** button there too.
- **Save drawing version** is a quick, one-click way to save a new version without
  opening the dialog — it auto-names it ("Version 1", "Version 2", …, never a name
  already in use). **Save drawing version as…** asks for the name first. A name that
  another version already has is refused (use **Replace with current** on that version
  instead). If all 5 slots are already full, both open the manager instead so you can
  pick a version to replace.

Restoring a version doesn't delete anything — you can switch back and forth between
saved versions as many times as you like.

**Exports follow the active version.** The version you last restored, saved or replaced is
the drawing's **active** version (marked "Active" in the list). While one is active, the
drawing's exported images carry its name: with versions "a" and "b", working on "a" writes
`drawing-a.png` and working on "b" writes `drawing-b.png`, so switching never overwrites the
other version's image, and a note can embed each one. Frame exports are named the same way
(`drawing-a-<frame>.png`). A drawing with no active version, such as one never saved as a
version, keeps the plain `drawing.png`. Edits on the canvas only update the image; the saved
version itself changes only with **Replace with current**.

The images follow their version: **Rename** renames them (and the links to them), and
**Delete** deletes them; once the active version is deleted, exports go back to
`drawing.png`. Because each version's name becomes part of a file name, two versions can't
have names that would give the same file (such as "Draft A" and "draft-a"). The active
version never expires, even an automatic one.

Scripts can also save **automatic** versions (see the [scripting API](api.md)), such as a
backup taken before a script rewrites the drawing. They're marked "automatic" in the list,
don't take one of your 5 slots (they have 5 of their own, and a new one replaces the
oldest when they're full), and are removed after the number of days set in
[Automatic versions expire after](settings.md#automatic-versions-expire-after-days).
Versions you save yourself never expire.

Only available when a drawing is open.

---

## Manage versions across the vault… / Remove expired automatic versions

**Manage versions across the vault…** lists every saved version in the vault, grouped by
name, with how many drawings have it (hover the count for their paths) and how many are
automatic or expired. Type in **Filter** to narrow the list. **Remove from all** removes
that version from every drawing that has it, after a second click to confirm. When some
automatic versions have expired, a **Remove expired** button removes them all.

**Remove expired automatic versions** does the same without opening the window.
Expired versions are also removed whenever a drawing's versions are saved, so this is
only needed to clean up drawings you haven't touched since.

Available anywhere, no drawing needs to be open.

---

## Re-export all drawings / Re-export drawings in folder

Runs each drawing's automatic export again, as if it were saved: the companion SVG/PNG
files and frame files, following each file's own [export settings](settings.md#auto-export).
Useful after a fix that changes how drawings render. **Re-export all drawings** covers the
whole vault; **Re-export drawings in folder** (right-click a folder in the file explorer)
covers that folder and its subfolders. A drawing that fails is skipped and listed at the
end; the drawings themselves aren't changed.

---

## A note on automatic export

You usually don't need the export commands at all. By default the plugin writes
companion `.svg` and `.png` files **every time you save** a drawing. The export
commands are there for when you want to export on demand or with one-off options. See
[Auto-export settings](settings.md#auto-export) for how to control this.
