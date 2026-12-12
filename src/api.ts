import { App, TFile } from "obsidian";
import type SvgPlugin from "./main";
import { modifyDrawingFile } from "./drawingFile";
import {
  extractSvg,
  replaceSvg,
  reconcileLinkedFiles,
  extractSnapshots,
  replaceSnapshots,
  getCanvasBg,
  setCanvasBg,
  getDrawingVersion,
  setDrawingVersion,
} from "./data/SvgData";
import type { DrawingSnapshot } from "./data/SvgData";
import { activeSnapshot, addSnapshot, isExpiredSnapshot, pruneExpiredSnapshots } from "./data/versions";
import { removeVersionExports } from "./fileSync";
import { runMigrations } from "./data/migrations";
import { isSvgDrawingFile, resolveEffectiveSettings } from "./data/frontmatter";
import { autoExport } from "./export/exporter";

/**
 * Headless drawing access for scripts and agents, reached through
 * `app.plugins.plugins["obsidian-svg-plugin"].api` (e.g. via `obsidian eval`).
 * Works on the drawing file, not a live editor, so nothing needs to be open.
 */
/** A saved version's metadata (its SVG is read with `readVersion`). */
export interface VersionInfo {
  name: string;
  /** ISO timestamp. */
  createdAt: string;
  /** Saved automatically: its own pool, removed after the "automatic versions" setting's days. */
  auto: boolean;
  /** An automatic version past its expiry, removed at the drawing's next version write. */
  expired: boolean;
}

/** A version found by a vault-wide listing. */
export interface VaultVersionInfo extends VersionInfo {
  path: string;
}

/** Options for saving a version. */
export interface VersionOptions {
  /**
   * Save it as an automatic version: it doesn't take one of the 5 manual slots
   * (a full automatic pool drops its oldest) and expires after the
   * "automatic versions" setting's days.
   */
  auto?: boolean;
}

/**
 * Headless drawing access for scripts and agents, reached through
 * `app.plugins.plugins["obsidian-svg-plugin"].api` (e.g. via `obsidian eval`).
 * Works on the drawing file, not a live editor, so nothing needs to be open.
 * Every call that writes a drawing's versions also drops its expired automatic ones.
 */
export interface SketchEditorApi {
  /** The drawing's stored SVG (as saved, bookkeeping attributes included), or null. */
  readDrawing(path: string): Promise<string | null>;
  /**
   * Replace the drawing's SVG and run the file's auto-export, like an editor save.
   * `snapshot` first saves the current drawing as a named version (replacing a
   * version of the same name; a manual one throws when the 5 manual slots are full).
   */
  writeDrawing(path: string, svg: string, opts?: { snapshot?: string } & VersionOptions): Promise<void>;
  /**
   * Save `svg` as a named version without touching the live drawing or its
   * exports (replacing a version of the same name; a manual one throws when the list is full).
   */
  saveVersion(path: string, name: string, svg: string, opts?: VersionOptions): Promise<void>;
  /** The drawing's saved versions, in list order. */
  listVersions(path: string): Promise<VersionInfo[]>;
  /** The SVG saved as version `name`, or null when there is none. */
  readVersion(path: string, name: string): Promise<string | null>;
  /** Remove version `name` and its exported files; resolves false when the drawing has no such version. */
  deleteVersion(path: string, name: string): Promise<boolean>;
  /** Every drawing's versions, optionally only those named `name`. */
  listAllVersions(name?: string): Promise<VaultVersionInfo[]>;
  /** Remove version `name` from every drawing; resolves the paths of the drawings changed. */
  deleteVersionEverywhere(name: string): Promise<string[]>;
  /** Remove expired automatic versions from every drawing; resolves how many were removed. */
  pruneExpiredVersions(): Promise<number>;
  /**
   * Run the file's auto-export (companions and frames, per its resolved settings). With an active version (the one
   * last restored or saved in the editor), the files carry its name: `drawing-<version>.png`.
   */
  exportDrawing(path: string): Promise<void>;
  /**
   * Run the auto-export of every drawing in `folder` (and its subfolders), or of
   * the whole vault. One drawing failing doesn't stop the rest.
   */
  exportDrawings(folder?: string): Promise<{ exported: string[]; failed: { path: string; error: string }[] }>;
}

export function createApi(plugin: SvgPlugin): SketchEditorApi {
  const app = plugin.app;

  const keepDays = () => plugin.settings.autoVersionKeepDays;
  const compress = () => plugin.settings.compressDrawingData;

  const api: SketchEditorApi = {
    async readDrawing(path) {
      return extractSvg(await app.vault.read(drawingFile(app, path)));
    },

    async writeDrawing(path, svg, opts = {}) {
      const file = drawingFile(app, path);
      await modifyDrawing(file, (content) => {
        const current = extractSvg(content);
        let snapshots = pruneExpiredSnapshots(extractSnapshots(content), keepDays());
        if (opts.snapshot && current) {
          snapshots = addSnapshot(snapshots, opts.snapshot, current, { auto: opts.auto, label: file.path });
        }
        const stamped = stamp(svg, current);
        return replaceSnapshots(reconcileLinkedFiles(replaceSvg(content, stamped, compress()), stamped), snapshots, compress());
      });
      await api.exportDrawing(file.path);
    },

    async saveVersion(path, name, svg, opts = {}) {
      const file = drawingFile(app, path);
      await editVersions(file, (snapshots, content) =>
        addSnapshot(snapshots, name, stamp(svg, extractSvg(content)), { auto: opts.auto, label: file.path }));
    },

    async listVersions(path) {
      const now = Date.now();
      return extractSnapshots(await app.vault.read(drawingFile(app, path))).map((s) => info(s, now));
    },

    async readVersion(path, name) {
      const snapshots = extractSnapshots(await app.vault.read(drawingFile(app, path)));
      return snapshots.find((s) => s.name === name)?.svg ?? null;
    },

    async deleteVersion(path, name) {
      const file = drawingFile(app, path);
      let found: DrawingSnapshot | undefined;
      await editVersions(file, (snapshots) => {
        found = snapshots.find((s) => s.name === name);
        return snapshots.filter((s) => s.name !== name);
      });
      if (found) await removeVersionExports(plugin, file.path, found);
      return !!found;
    },

    async listAllVersions(name) {
      const now = Date.now();
      const out: VaultVersionInfo[] = [];
      for (const file of drawingsIn()) {
        for (const s of extractSnapshots(await app.vault.cachedRead(file))) {
          if (name === undefined || s.name === name) out.push({ path: file.path, ...info(s, now) });
        }
      }
      return out;
    },

    async deleteVersionEverywhere(name) {
      const changed: string[] = [];
      for (const file of drawingsIn()) {
        const content = await app.vault.cachedRead(file);
        if (!extractSnapshots(content).some((s) => s.name === name)) continue;
        if (await api.deleteVersion(file.path, name)) changed.push(file.path);
      }
      return changed;
    },

    async pruneExpiredVersions() {
      let removed = 0;
      for (const file of drawingsIn()) {
        const content = await app.vault.cachedRead(file);
        const expired = extractSnapshots(content).filter((s) => isExpiredSnapshot(s, keepDays())).length;
        if (!expired) continue;
        await editVersions(file, (snapshots) => snapshots); // editVersions drops the expired ones
        removed += expired;
      }
      return removed;
    },

    async exportDrawing(path) {
      const file = drawingFile(app, path);
      const content = await app.vault.read(file);
      const stored = extractSvg(content);
      if (!stored) throw new Error(`No drawing in "${file.path}"`);
      const active = activeSnapshot(extractSnapshots(content));
      const bg = getCanvasBg(stored);
      const svg = setDrawingVersion(runMigrations(setCanvasBg(stored, null), getDrawingVersion(stored)), null);
      const effective = resolveEffectiveSettings(app, file, plugin.settings);
      await autoExport(
        app, file, svg, plugin.settings, effective, bg ?? "#ffffff", () => plugin.saveSettings(),
        active ? { id: active.id, name: active.name } : undefined,
      );
    },

    async exportDrawings(folder) {
      const exported: string[] = [];
      const failed: { path: string; error: string }[] = [];
      for (const file of drawingsIn(folder)) {
        try {
          await api.exportDrawing(file.path);
          exported.push(file.path);
        } catch (e) {
          failed.push({ path: file.path, error: (e as Error).message });
        }
      }
      return { exported, failed };
    },
  };
  // Stamp the running version (so no migration re-runs on the new SVG) and
  // carry over the canvas background unless the new SVG sets its own.
  function stamp(svg: string, current: string | null): string {
    const stamped = setDrawingVersion(svg, plugin.manifest.version);
    return getCanvasBg(stamped) === null && current ? setCanvasBg(stamped, getCanvasBg(current)) : stamped;
  }

  function modifyDrawing(file: TFile, edit: (content: string) => string | null): Promise<void> {
    return modifyDrawingFile(app, file, edit);
  }

  /** Rewrite only the versions list (expired automatic ones dropped first); no write when nothing changed. */
  function editVersions(file: TFile, edit: (snapshots: DrawingSnapshot[], content: string) => DrawingSnapshot[]): Promise<void> {
    return modifyDrawing(file, (content) => {
      const before = extractSnapshots(content);
      const next = edit(pruneExpiredSnapshots(before, keepDays()), content);
      if (JSON.stringify(next) === JSON.stringify(before)) return null;
      return replaceSnapshots(content, next, compress());
    });
  }

  function info(s: DrawingSnapshot, now: number): VersionInfo {
    return { name: s.name, createdAt: s.createdAt, auto: s.auto === true, expired: isExpiredSnapshot(s, keepDays(), now) };
  }

  /** The vault's drawings, or those under `folder`. */
  function drawingsIn(folder?: string): TFile[] {
    const prefix = folder ? folder.replace(/\/+$/, "") + "/" : "";
    return app.vault.getMarkdownFiles()
      .filter((f) => (!prefix || f.path.startsWith(prefix)) && isSvgDrawingFile(app, f))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  return api;
}

function drawingFile(app: App, path: string): TFile {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) throw new Error(`No file at "${path}"`);
  return file;
}
