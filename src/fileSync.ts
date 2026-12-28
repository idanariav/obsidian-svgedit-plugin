import { TAbstractFile, TFile, normalizePath } from "obsidian";
import type SvgPlugin from "./main";
import type { SvgView } from "./view/SvgView";
import { getCompanionPath, exportManifestKey, exportManifestKeysOf, frameFileSuffix, ensureParentFolder } from "./export/exporter";
import { versionFileSuffix } from "./data/versions";
import { extractSnapshots, extractSvg } from "./data/SvgData";
import { listFrames } from "./export/frames";
import { isSvgDrawingFile } from "./data/frontmatter";
import { rewriteVaultLinks, rewriteDrawingVaultLinks } from "./data/SvgData";
import { modifyDrawingFile } from "./drawingFile";
import {
  FRONTMATTER_KEY_PLUGIN,
  LEGACY_FRONTMATTER_KEY_PLUGIN,
  FRONTMATTER_PLUGIN_VALUE,
  SNAPSHOTS_SECTION_HEADING,
  VIEW_TYPE_SVG,
} from "./constants";

/**
 * Register vault rename/delete event handlers and keep `plugin.svgDrawingPaths`
 * up to date via metadataCache changes.
 *
 * Call this once during plugin load, after `svgDrawingPaths` has been seeded.
 */
export function registerFileSyncHandlers(plugin: SvgPlugin): void {
  // Keep the tracked-paths set in sync as frontmatter changes
  plugin.registerEvent(
    plugin.app.metadataCache.on("changed", (file) => {
      const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter;
      const marker = fm?.[FRONTMATTER_KEY_PLUGIN] ?? fm?.[LEGACY_FRONTMATTER_KEY_PLUGIN];
      if (marker === FRONTMATTER_PLUGIN_VALUE) {
        plugin.svgDrawingPaths.add(file.path);
      } else {
        plugin.svgDrawingPaths.delete(file.path);
      }
    }),
  );

  plugin.registerEvent(
    plugin.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
      if (!(file instanceof TFile)) return;
      void handleRename(plugin, file, oldPath);
    }),
  );

  plugin.registerEvent(
    plugin.app.vault.on("delete", (file: TAbstractFile) => {
      if (!(file instanceof TFile)) return;
      // Unconditional — this is basic view-lifecycle hygiene (a tab can't stay
      // open showing a file that no longer exists), not a "keep companions in
      // sync" preference, so it must not be gated by settings.keepInSync below.
      closeLeavesForDeletedFile(plugin, file);
      void handleDelete(plugin, file);
    }),
  );
}

/**
 * Close any open drawing tab(s) showing `file`, now that it's gone from the
 * vault. Obsidian doesn't reliably detach a custom TextFileView's leaf on its
 * own here — notably when the delete is triggered from the tab's own
 * right-click "Delete file" menu item — which otherwise leaves the drawing
 * open with a dead file reference: unresponsive, with no way to close it
 * short of reloading Obsidian. markFileDeleted() runs first so the view's
 * unload path doesn't then try to flush a save to (or export companions for)
 * the file we just watched disappear.
 */
function closeLeavesForDeletedFile(plugin: SvgPlugin, file: TFile): void {
  for (const leaf of plugin.app.workspace.getLeavesOfType(VIEW_TYPE_SVG)) {
    const view = leaf.view as SvgView;
    if (view.file?.path !== file.path) continue;
    view.markFileDeleted();
    leaf.detach();
  }
}

/**
 * After a file rename, repoint any shape-library entry whose `linkedFile`
 * referred to the old path, so future imports of that shape stamp a live
 * wikilink instead of a broken one — and rewrite the `data-vault-link`
 * attributes already baked into each entry's `svgContent` (a composite shape
 * can carry links to several source files). Returns true if any entry changed.
 *
 * Stored links come from `fileToLinktext(file, "")` (see resolveVaultLink),
 * which is the basename under Obsidian's default "shortest path" but can be a
 * longer path when ambiguous. A `#frame` suffix, if present, is preserved.
 */
function updateShapeLinksOnRename(
  plugin: SvgPlugin,
  file: TFile,
  oldPath: string,
): boolean {
  const store = plugin.settings.userShapes;
  let changed = false;
  const newLink = plugin.app.metadataCache.fileToLinktext(file, "");
  const matches = (base: string) => linktextPointsTo(base, oldPath);
  for (const category of Object.values(store.shapes)) {
    for (const entry of Object.values(category)) {
      if (entry.svgContent) {
        const rewritten = rewriteVaultLinks(entry.svgContent, matches, newLink);
        if (rewritten !== entry.svgContent) {
          entry.svgContent = rewritten;
          changed = true;
        }
      }
      if (!entry.linkedFile) continue;
      const hashIdx = entry.linkedFile.indexOf("#");
      const base = hashIdx >= 0 ? entry.linkedFile.slice(0, hashIdx) : entry.linkedFile;
      const frame = hashIdx >= 0 ? entry.linkedFile.slice(hashIdx) : ""; // includes '#'
      if (!matches(base)) continue;
      entry.linkedFile = frame ? `${newLink}${frame}` : newLink;
      changed = true;
    }
  }
  return changed;
}

// ── Drawings that import a renamed file ────────────────────────────────────────
// Every drawing that imported a shape from the renamed file carries its old
// linktext in `data-vault-link` attributes inside the (compressed) SVG and its
// saved versions. Obsidian's link updater only fixes the plain-text
// "## Linked Files" copy, which reconcileLinkedFiles then regenerates from the
// stale attributes on the next save. So rewrite the attributes too.
//
// Renames are queued and flushed once after a quiet period: a bulk rename (a
// folder move, a scripted rename of many files) then costs one pass over the
// drawings instead of one per file, and the pass runs after Obsidian's own
// link updater has finished writing the same files.

/** Quiet period after the last rename before drawings are rewritten. */
export const DRAWING_LINK_FLUSH_DELAY_MS = 2000;

interface PendingRename {
  file: TFile;
  oldPath: string;
}

const pendingRenames = new WeakMap<SvgPlugin, PendingRename[]>();
const flushTimers = new WeakMap<SvgPlugin, number>();

function queueDrawingLinkRewrite(plugin: SvgPlugin, file: TFile, oldPath: string): void {
  const queue = pendingRenames.get(plugin) ?? [];
  queue.push({ file, oldPath });
  pendingRenames.set(plugin, queue);
  const prev = flushTimers.get(plugin);
  if (prev !== undefined) window.clearTimeout(prev);
  flushTimers.set(
    plugin,
    window.setTimeout(() => void flushDrawingLinkRewrites(plugin), DRAWING_LINK_FLUSH_DELAY_MS),
  );
}

function fileBaseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
}

/**
 * Rewrite queued renames into every tracked drawing. Exported for tests.
 * Renames apply in order, so a chain (A→B, then B→C) within one batch lands on C.
 */
export async function flushDrawingLinkRewrites(plugin: SvgPlugin): Promise<void> {
  const queue = pendingRenames.get(plugin) ?? [];
  pendingRenames.delete(plugin);
  flushTimers.delete(plugin);
  if (queue.length === 0) return;

  const { app } = plugin;
  const steps = queue.map(({ file, oldPath }) => ({
    matches: (base: string) => linktextPointsTo(base, oldPath),
    newLink: app.metadataCache.fileToLinktext(file, ""),
  }));
  const rewrite = (svg: string) =>
    steps.reduce((acc, s) => rewriteVaultLinks(acc, s.matches, s.newLink), svg);

  // Cheap text prefilter before decompressing: "## Linked Files" mirrors the
  // live SVG's links, holding either the old name or (if Obsidian's updater
  // already ran) the new one. Saved versions can hold links the live SVG
  // dropped, so a drawing with versions is always checked.
  const needles = queue.flatMap(({ file, oldPath }, i) => [
    `[[${fileBaseName(oldPath)}`,
    `[[${oldPath.replace(/\.md$/i, "")}`,
    `[[${file.basename}`,
    `[[${steps[i].newLink}`,
  ]);

  for (const path of Array.from(plugin.svgDrawingPaths)) {
    const drawing = app.vault.getAbstractFileByPath(path);
    if (!(drawing instanceof TFile)) continue;
    const raw = await app.vault.cachedRead(drawing);
    const candidate =
      raw.includes(SNAPSHOTS_SECTION_HEADING) || needles.some((n) => raw.includes(n));
    if (!candidate) continue;
    try {
      await modifyDrawingFile(app, drawing, (content) => rewriteDrawingVaultLinks(content, rewrite));
    } catch (e) {
      console.error(`[Sketch Editor] failed to update vault links in ${path}`, e);
    }
  }
}

/** True if a stored linktext base referred to the file now at `oldPath`. */
function linktextPointsTo(base: string, oldPath: string): boolean {
  const stripMd = (s: string) => s.replace(/\.md$/i, "");
  const baseName = (s: string) => {
    const slash = s.lastIndexOf("/");
    return slash >= 0 ? s.slice(slash + 1) : s;
  };
  // Full-path match (the link carried the folder path)
  const baseAsPath = /\.[^/]+$/.test(base) ? base : `${base}.md`;
  if (baseAsPath === oldPath) return true;
  // Basename match (shortest-path link — the common case)
  return stripMd(baseName(base)) === stripMd(baseName(oldPath));
}

async function handleRename(
  plugin: SvgPlugin,
  file: TFile,
  oldPath: string,
): Promise<void> {
  if (updateShapeLinksOnRename(plugin, file, oldPath)) {
    await plugin.saveSettings();
    plugin.reloadUserDataInAllViews();
  }

  // Not gated on keepInSync: that setting is about companion .svg/.png files,
  // while a stale data-vault-link is a broken link regardless.
  queueDrawingLinkRewrite(plugin, file, oldPath);

  if (!plugin.settings.keepInSync) return;

  // Identify the drawing by reading the renamed file's frontmatter directly,
  // rather than trusting the pre-seeded svgDrawingPaths set (which can be empty
  // if the metadataCache wasn't ready when the set was seeded). After a rename
  // the file content is unchanged, so the cache still carries the frontmatter
  // under the new path. Fall back to the tracked set for robustness.
  if (!isSvgDrawingFile(plugin.app, file) && !plugin.svgDrawingPaths.has(oldPath)) {
    return;
  }

  // Update tracked path immediately
  plugin.svgDrawingPaths.delete(oldPath);
  plugin.svgDrawingPaths.add(file.path);

  for (const ext of ["svg", "png"] as const) {
    const oldCompanion = normalizePath(getCompanionPath(oldPath, ext, plugin.settings));
    const newCompanion = normalizePath(getCompanionPath(file.path, ext, plugin.settings));
    if (oldCompanion === newCompanion) continue;

    const companionFile = plugin.app.vault.getAbstractFileByPath(oldCompanion);
    if (!(companionFile instanceof TFile)) continue;

    // A companion may already exist at the new path: the open view's autoExport
    // re-writes companions under the renamed file's path on save, and that can
    // win the race against this handler. renameFile() throws if the destination
    // exists, which would orphan the old-named file. In that case the newly
    // exported companion is the source of truth — drop the stale old one.
    if (plugin.app.vault.getAbstractFileByPath(newCompanion) instanceof TFile) {
      await plugin.app.vault.delete(companionFile);
      continue;
    }
    try {
      await ensureParentFolder(plugin.app.vault, newCompanion);
      await plugin.app.fileManager.renameFile(companionFile, newCompanion);
    } catch {
      // Lost the race after the existence check above — remove the orphan.
      if (plugin.app.vault.getAbstractFileByPath(oldCompanion) instanceof TFile) {
        await plugin.app.vault.delete(companionFile);
      }
    }
  }

  await renameFrameExports(plugin, file, oldPath);
}

/**
 * Carry the drawing's suffixed exports (per-frame `<name>-<frame>.svg` and per-version
 * `<name>-<version>.png`, recorded in `frameExportManifest` under the drawing's path
 * and its versions' keys) over to the new name: rename each recorded file through the
 * file manager (so links to it update) and re-key the manifest. Without this they'd be
 * orphaned under the old name and the manifest would no longer know to clean them up.
 */
async function renameFrameExports(plugin: SvgPlugin, file: TFile, oldPath: string): Promise<void> {
  const manifest = plugin.settings.frameExportManifest;
  if (!manifest) return;
  const keys = exportManifestKeysOf(manifest, oldPath);
  if (!keys.length) return;

  const oldStem = companionStem(plugin, oldPath);
  const newStem = companionStem(plugin, file.path);
  for (const key of keys) {
    // Same race as the companions above: a save may already have exported under
    // the new name, which then wins.
    const next = await moveExports(plugin, manifest[key], oldStem, newStem, "keep-target");
    const newKey = file.path + key.slice(oldPath.length);
    delete manifest[key];
    manifest[newKey] = [...new Set([...(manifest[newKey] ?? []), ...next])];
  }
  await plugin.saveSettings();
}

/** A drawing's companion path without the extension: what a suffix is appended to. */
function companionStem(plugin: SvgPlugin, drawingPath: string): string {
  return normalizePath(getCompanionPath(drawingPath, "svg", plugin.settings)).replace(/\.svg$/, "");
}

/**
 * Rename each file of `paths` that starts with `oldStem` to start with `newStem` instead, through the file manager so
 * links to it follow. When the target exists, "keep-target" drops the source (a save already wrote the target, which
 * is current) and "replace-target" deletes the target first (a stale file nothing records). Returns the new paths.
 */
async function moveExports(
  plugin: SvgPlugin,
  paths: string[],
  oldStem: string,
  newStem: string,
  onConflict: "keep-target" | "replace-target",
): Promise<string[]> {
  const { vault, fileManager } = plugin.app;
  const next: string[] = [];
  for (const path of paths) {
    if (!path.startsWith(oldStem)) {
      next.push(path);
      continue;
    }
    const target = newStem + path.slice(oldStem.length);
    const existing = vault.getAbstractFileByPath(path);
    const occupant = vault.getAbstractFileByPath(target);
    if (existing instanceof TFile && occupant instanceof TFile) {
      if (onConflict === "keep-target") {
        await vault.delete(existing);
        next.push(target);
        continue;
      }
      await vault.delete(occupant);
    }
    if (existing instanceof TFile) {
      try {
        await ensureParentFolder(vault, target);
        await fileManager.renameFile(existing, target);
      } catch (e) {
        console.error("[Sketch Editor] failed to rename export:", path, e);
        next.push(path);
        continue;
      }
    }
    next.push(target);
  }
  return next;
}

/** A version as its export files are found: `svg` is its content, whose frames name one-off frame exports. */
type ExportedVersion = { id: string; name: string; svg?: string };

/**
 * A version's export files: the ones recorded for it, plus any one-off exports of it that exist. Those aren't recorded
 * (the next auto-export would delete them as stale), so they're found by their exact names: the whole canvas, and one
 * per frame of the version or of the drawing. A name that another version owns is left alone.
 */
async function versionExportPaths(
  plugin: SvgPlugin,
  drawingPath: string,
  version: ExportedVersion,
): Promise<{ recorded: string[]; oneOff: string[] }> {
  const manifest = plugin.settings.frameExportManifest ?? {};
  const key = exportManifestKey(drawingPath, version.id);
  const recorded = manifest[key] ?? [];
  const drawing = plugin.app.vault.getAbstractFileByPath(drawingPath);
  const content = drawing instanceof TFile ? await plugin.app.vault.read(drawing) : "";
  const frames = [version.svg, extractSvg(content)].flatMap((svg) => (svg ? listFrames(svg).map((f) => f.name) : []));
  const companionsOf = (suffix: string) =>
    (["svg", "png"] as const).map((ext) => normalizePath(getCompanionPath(drawingPath, ext, plugin.settings, suffix)));

  const owned = new Set([
    ...exportManifestKeysOf(manifest, drawingPath).filter((k) => k !== key).flatMap((k) => manifest[k]),
    ...extractSnapshots(content).filter((s) => s.id !== version.id).flatMap((s) => companionsOf(versionFileSuffix(s.name))),
  ]);
  const suffix = versionFileSuffix(version.name);
  const oneOff = [...new Set([suffix, ...frames.map((f) => suffix + frameFileSuffix(f))])]
    .flatMap(companionsOf)
    .filter((p) => !recorded.includes(p) && !owned.has(p) && plugin.app.vault.getAbstractFileByPath(p) instanceof TFile);
  return { recorded, oneOff };
}

/**
 * After version `version` of a drawing was renamed from `oldName`, rename its export files to the new suffix
 * (`drawing-old.png` → `drawing-new.png`), so notes embedding them keep pointing at that version.
 */
export async function renameVersionExports(
  plugin: SvgPlugin,
  drawingPath: string,
  version: ExportedVersion,
  oldName: string,
): Promise<void> {
  const stem = companionStem(plugin, drawingPath);
  const oldStem = stem + versionFileSuffix(oldName);
  const newStem = stem + versionFileSuffix(version.name);
  if (oldStem === newStem) return;
  const { recorded, oneOff } = await versionExportPaths(plugin, drawingPath, { ...version, name: oldName });
  await moveExports(plugin, oneOff, oldStem, newStem, "replace-target");
  if (!recorded.length) return;
  const next = await moveExports(plugin, recorded, oldStem, newStem, "replace-target");
  plugin.settings.frameExportManifest[exportManifestKey(drawingPath, version.id)] = next;
  await plugin.saveSettings();
}

/** After version `version` of a drawing was deleted, delete its export files and forget them. */
export async function removeVersionExports(
  plugin: SvgPlugin,
  drawingPath: string,
  version: ExportedVersion,
): Promise<void> {
  const { recorded, oneOff } = await versionExportPaths(plugin, drawingPath, version);
  for (const path of [...recorded, ...oneOff]) {
    const f = plugin.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) await plugin.app.vault.delete(f);
  }
  const key = exportManifestKey(drawingPath, version.id);
  if (!plugin.settings.frameExportManifest?.[key]) return;
  delete plugin.settings.frameExportManifest[key];
  await plugin.saveSettings();
}

async function handleDelete(plugin: SvgPlugin, file: TFile): Promise<void> {
  if (!plugin.settings.keepInSync) return;
  if (!plugin.svgDrawingPaths.has(file.path)) return;

  plugin.svgDrawingPaths.delete(file.path);

  // Snapshot companion paths before any async delay: the plain companions plus
  // every recorded per-frame and per-version export.
  const manifest = plugin.settings.frameExportManifest ?? {};
  const keys = exportManifestKeysOf(manifest, file.path);
  const companions = [
    ...(["svg", "png"] as const).map((ext) => getCompanionPath(file.path, ext, plugin.settings)),
    ...keys.flatMap((k) => manifest[k]),
  ];
  if (keys.length) {
    for (const k of keys) delete manifest[k];
    void plugin.saveSettings();
  }

  // Short delay: let Obsidian finish closing any open views of the deleted file
  window.setTimeout(() => {
    for (const companionPath of companions) {
      const f = plugin.app.vault.getAbstractFileByPath(normalizePath(companionPath));
      if (f instanceof TFile) plugin.app.vault.delete(f);
    }
  }, 500);
}
