import { App, TFile, Vault, normalizePath } from "obsidian";
import { svgToPngArrayBuffer } from "./raster";
import { prepareSvgForExport, listFrames, resolveExportJobs } from "./frames";
import { decodeGradientBg, bakeGradientIntoSvg } from "../data/SvgData";
import { bakeExternalEmbedsForExport } from "../data/lockedEmbeds";
import { listFonts } from "../data/fontVault";
import { embedFonts } from "./fonts";
import { fileNameSuffix } from "../data/uniqueName";
import type { SvgPluginSettings, EffectiveDrawingSettings } from "../settings/defaults";

/**
 * Resolve the companion file path for a drawing.
 *
 * If `settings.exportFolderMappings` contains an entry whose sourceFolder is a
 * prefix of `sourcePath`, the companion is written to `exportFolder` instead of
 * next to the source file.  Longest-prefix match wins.  With `mirrorSubfolders`,
 * the drawing's folders below sourceFolder are kept below exportFolder.
 */
export function getCompanionPath(
  sourcePath: string,
  ext: "svg" | "png",
  settings: SvgPluginSettings,
  suffix = "",
): string {
  const stem = sourcePath.split("/").pop()!.replace(/\.md$/, "");
  const basename = stem + suffix + "." + ext;

  let bestLen = 0;
  let exportFolder = "";
  let subfolders = "";
  for (const mapping of settings.exportFolderMappings) {
    const srcFolder = mapping.sourceFolder.replace(/\/?$/, "/");
    if (sourcePath.startsWith(srcFolder) && srcFolder.length > bestLen) {
      bestLen = srcFolder.length;
      exportFolder = mapping.exportFolder;
      subfolders = mapping.mirrorSubfolders
        ? sourcePath.slice(srcFolder.length, sourcePath.lastIndexOf("/") + 1)
        : "";
    }
  }

  if (exportFolder) {
    return normalizePath(exportFolder.replace(/\/?$/, "/") + subfolders + basename);
  }
  return normalizePath(sourcePath.replace(/[^/]+$/, basename));
}

/** Create the folders above `path` that don't exist yet: neither writing nor renaming a file creates them. */
export async function ensureParentFolder(vault: Vault, path: string): Promise<void> {
  const parts = path.split("/").slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const folder = parts.slice(0, i).join("/");
    if (await vault.adapter.exists(folder)) continue;
    try {
      await vault.createFolder(folder);
    } catch (e) {
      // Another export of the same drawing may have created it meanwhile.
      if (!(await vault.adapter.exists(folder))) throw e;
    }
  }
}

/**
 * Turn a frame name into a filename-safe path suffix (e.g. "Hero shot" →
 * "-hero-shot"). Used by one-off frame exports so they land in a distinct file
 * that auto-export-on-save never overwrites.
 */
export function frameFileSuffix(frameName: string): string {
  return fileNameSuffix(frameName);
}

/**
 * Make the SVG self-contained: inline external embeds and the vault fonts its
 * text uses. Without the fonts, every export path that doesn't go through the
 * live editor (headless API, auto-export of a closed file) renders text in a
 * default serif.
 */
async function bakeForExport(app: App, svgString: string, sourcePath: string, settings: SvgPluginSettings): Promise<string> {
  const baked = await bakeExternalEmbedsForExport(app, svgString, sourcePath);
  return embedFonts(baked, await listFonts(app.vault, settings.fontsFolder));
}

export async function exportSvg(
  app: App,
  sourceFile: TFile,
  svgString: string,
  settings: SvgPluginSettings,
  frameName = "",
  pathSuffix = "",
): Promise<void> {
  const path = getCompanionPath(sourceFile.path, "svg", settings, pathSuffix);
  const baked = await bakeForExport(app, svgString, sourceFile.path, settings);
  await ensureParentFolder(app.vault, path);
  await app.vault.adapter.write(path, prepareSvgForExport(baked, frameName));
}

export async function exportPng(
  app: App,
  sourceFile: TFile,
  svgString: string,
  scale: number,
  transparent = false,
  settings: SvgPluginSettings,
  frameName = "",
  pathSuffix = "",
  bgColor = "#ffffff",
): Promise<void> {
  const path = getCompanionPath(sourceFile.path, "png", settings, pathSuffix);
  const baked = await bakeForExport(app, svgString, sourceFile.path, settings);
  let svg = prepareSvgForExport(baked, frameName);
  let solidBg = bgColor;
  // A gradient background can't be a ctx.fillStyle, so bake it into the SVG as
  // a full-canvas rect and rasterize transparently (the gradient is now drawn
  // by the SVG itself). Solid colors keep the simpler fillStyle path. Skip when
  // a transparent export was requested — then no background is wanted at all.
  const gradientXml = transparent ? null : decodeGradientBg(bgColor);
  if (gradientXml) {
    svg = bakeGradientIntoSvg(svg, gradientXml);
    transparent = true;
    solidBg = "#ffffff";
  }
  const buf = await svgToPngArrayBuffer(svg, scale, transparent, solidBg);
  await ensureParentFolder(app.vault, path);
  await app.vault.adapter.writeBinary(path, buf);
}

export interface ExportFormats {
  svg: boolean;
  png: boolean;
}

/** The drawing's active version (see DrawingSnapshot.active): its exports carry its name as a suffix. */
export interface ExportVersion {
  id: string;
  name: string;
}

/**
 * The `frameExportManifest` key a drawing's export files are recorded under: its path, or for the files of one of its
 * versions, its path plus the version id (`<path>::<id>`; `:` can't be in a vault file name). The version id, not its
 * name, so a rename keeps the record.
 */
export function exportManifestKey(drawingPath: string, versionId?: string): string {
  return versionId ? `${drawingPath}::${versionId}` : drawingPath;
}

/** The manifest keys of a drawing: its own and each of its versions'. */
export function exportManifestKeysOf(manifest: Record<string, string[]>, drawingPath: string): string[] {
  return Object.keys(manifest).filter((k) => k === drawingPath || k.startsWith(`${drawingPath}::`));
}

/** The drawing whose recorded export `exportPath` is (a version or frame image), or null. */
export function drawingPathForExport(manifest: Record<string, string[]>, exportPath: string): string | null {
  for (const [key, paths] of Object.entries(manifest)) {
    if (paths.includes(exportPath)) return key.split("::")[0];
  }
  return null;
}

/**
 * Export the drawing in the given formats, honouring the file's resolved
 * `exportFrame` (whole canvas, one frame, a list, or all frames). With an active
 * `version`, every file carries its suffix (`drawing-<version>.png`,
 * `drawing-<version>-<frame>.png`), so another version's exports are never overwritten.
 *
 * Suffixed files are recorded in `settings.frameExportManifest` (per version, see
 * exportManifestKey); any file recorded for this version and no longer produced (frame
 * deleted/renamed, or the mode switched back) is deleted. Only recorded files are
 * ever removed, never by name pattern.
 */
export async function exportDrawing(
  app: App,
  file: TFile,
  svgString: string,
  settings: SvgPluginSettings,
  effective: EffectiveDrawingSettings,
  formats: ExportFormats,
  bgColor = "#ffffff",
  saveSettings: () => Promise<void> = async () => {},
  version?: ExportVersion,
): Promise<void> {
  const versionSuffix = version ? frameFileSuffix(version.name) : "";
  const jobs = resolveExportJobs(effective.exportFrame, listFrames(svgString), frameFileSuffix)
    .map((job) => ({ ...job, suffix: versionSuffix + job.suffix }));
  const tasks: Promise<void>[] = [];
  const written: string[] = [];
  for (const job of jobs) {
    if (formats.svg) {
      tasks.push(exportSvg(app, file, svgString, settings, job.frameName, job.suffix));
      if (job.suffix) written.push(getCompanionPath(file.path, "svg", settings, job.suffix));
    }
    if (formats.png) {
      tasks.push(exportPng(app, file, svgString, settings.pngScale, effective.transparentBackground, settings, job.frameName, job.suffix, bgColor));
      if (job.suffix) written.push(getCompanionPath(file.path, "png", settings, job.suffix));
    }
  }
  await Promise.all(tasks);
  await removeStaleFrameExports(app, exportManifestKey(file.path, version?.id), settings, written, formats, saveSettings);
}

/** Delete files recorded under `key` (of the exported formats) not in `written`, then update the manifest. */
async function removeStaleFrameExports(
  app: App,
  key: string,
  settings: SvgPluginSettings,
  written: string[],
  formats: ExportFormats,
  saveSettings: () => Promise<void>,
): Promise<void> {
  const manifest = settings.frameExportManifest;
  const previous = manifest[key] ?? [];
  // A partial run (e.g. SVG-only quick export) must not touch the other format's files.
  const covered = (p: string) => (p.endsWith(".svg") ? formats.svg : formats.png);
  const stale = previous.filter((p) => covered(p) && !written.includes(p));
  for (const path of stale) {
    try {
      if (await app.vault.adapter.exists(path)) await app.vault.adapter.remove(path);
    } catch (e) {
      console.error("[Sketch Editor] failed to remove stale frame export:", path, e);
    }
  }
  const next = [...new Set([...previous.filter((p) => !stale.includes(p)), ...written])];
  if (JSON.stringify(next) === JSON.stringify(previous)) return;
  if (next.length) manifest[key] = next;
  else delete manifest[key];
  await saveSettings();
}

export async function autoExport(
  app: App,
  file: TFile,
  svgString: string,
  settings: SvgPluginSettings,
  effective: EffectiveDrawingSettings,
  bgColor = "#ffffff",
  saveSettings: () => Promise<void> = async () => {},
  version?: ExportVersion,
): Promise<void> {
  await exportDrawing(
    app, file, svgString, settings, effective,
    { svg: effective.autoExportSvg, png: effective.autoExportPng },
    bgColor, saveSettings, version,
  );
}
