import { TAbstractFile, TFile, normalizePath } from "obsidian";
import type SvgPlugin from "../main";
import {
  extractSvg,
  getCanvasBg,
  setCanvasBg,
  encodeGradientBg,
  decodeGradientBg,
  getDrawingVersion,
  setDrawingVersion,
  createDrawingTemplate,
  reconcileLinkedFiles,
  extractSnapshots,
} from "../data/SvgData";
import { activeSnapshot, versionFileSuffix } from "../data/versions";
import { runMigrations } from "../data/migrations";
import { getCompanionPath } from "../export/exporter";
import { uniqueVaultPath } from "../data/uniqueName";

/**
 * One entry of the editor's layout picker, in the svgedit fork's CanvasLayout
 * shape (`canvasLayouts.ts`). Every layout here is a drawing file in one of the
 * configured layout folders, so `id` is its path and the entry is `readOnly`
 * (edit, rename or delete the file itself; the picker follows).
 */
export interface LayoutEntry {
  id: string;
  name: string;
  w: number;
  h: number;
  bg: string;
  /** The gradient element's XML, when `bg` is `gradient`. */
  bgGradient?: string;
  svg: string;
  group: string;
  readOnly: true;
  vaultLink?: string;
  thumbnail?: string;
  /** The active version's export suffix, which its exported image carries. */
  exportSuffix?: string;
}

/** What the editor hands over when "Save current" is used. */
export interface CapturedLayout {
  name: string;
  w: number;
  h: number;
  bg: string;
  bgGradient?: string;
  svg: string;
}

const HEX_COLOR = /^#[0-9a-f]{3,8}$/i;
const WHITE = /^#fff(fff)?(ff)?$/i;

/** The configured layout folders, normalized, empties dropped. The first is where new layouts are saved. */
export function normalizeFolders(folders: string[]): string[] {
  return folders.map((f) => normalizePath(f.trim()).replace(/\/+$/, "")).filter((f) => f && f !== "/");
}

/** The layout folder `path` sits in (at any depth), or null. */
export function layoutFolderOf(path: string, folders: string[]): string | null {
  return folders.find((f) => path.startsWith(f + "/")) ?? null;
}

/** Strip characters a vault file name can't hold. */
export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Build a picker entry from a drawing's stored SVG: the root's width/height,
 * its stamped canvas background (a plain colour or a gradient) and the SVG as the editor would load it (bookkeeping stripped,
 * migrations applied). Null when the SVG has no usable size.
 */
export function layoutFromStoredSvg(
  path: string,
  stored: string,
  group: string,
): Omit<LayoutEntry, "vaultLink" | "thumbnail"> | null {
  const root = /<svg\b[^>]*>/.exec(stored)?.[0] ?? "";
  const w = parseFloat(/\swidth="([\d.]+)/.exec(root)?.[1] ?? "");
  const h = parseFloat(/\sheight="([\d.]+)/.exec(root)?.[1] ?? "");
  if (!(w > 0) || !(h > 0)) return null;
  const bgToken = getCanvasBg(stored);
  const bgGradient = bgToken ? decodeGradientBg(bgToken) : null;
  const svg = runMigrations(setDrawingVersion(setCanvasBg(stored, null), null), getDrawingVersion(stored));
  const name = path.split("/").pop()!.replace(/\.md$/, "");
  return {
    id: path,
    name,
    w: Math.round(w),
    h: Math.round(h),
    ...(bgGradient ? { bg: "gradient", bgGradient } : { bg: bgToken && HEX_COLOR.test(bgToken) ? bgToken : "#FFFFFF" }),
    svg,
    group,
    readOnly: true,
  };
}

/**
 * The editor's canvas layouts, read live from drawing files in the configured
 * layout folders (e.g. a "Layouts" folder and the vault's frameworks folder).
 *
 * The svgedit userDataAdapter reads layouts synchronously, so the entries are
 * kept in memory and updated from vault events: editing a layout drawing
 * changes what is applied, renaming it renames the entry, deleting it removes
 * it. "Save current" creates a new drawing in the first folder.
 */
export class LayoutLibrary {
  private entries = new Map<string, Omit<LayoutEntry, "vaultLink" | "thumbnail">>();

  constructor(private plugin: SvgPlugin) {}

  private get folders(): string[] {
    return normalizeFolders(this.plugin.settings.layoutFolders);
  }

  /** Re-read every layout drawing (on startup and when the folder setting changes). */
  async rebuild(): Promise<void> {
    this.entries.clear();
    const folders = this.folders;
    const files = this.plugin.app.vault.getMarkdownFiles().filter((f) => layoutFolderOf(f.path, folders));
    await Promise.all(files.map((f) => this.refresh(f)));
  }

  /** Listen for vault changes that add, change, move or remove a layout. */
  registerEvents(): void {
    const { app } = this.plugin;
    // metadataCache "changed" fires after a create or edit is indexed, so the
    // drawing frontmatter check below sees the file's current state.
    this.plugin.registerEvent(app.metadataCache.on("changed", (file) => void this.refresh(file)));
    this.plugin.registerEvent(
      app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
        this.entries.delete(oldPath);
        if (file instanceof TFile) void this.refresh(file);
      }),
    );
    this.plugin.registerEvent(app.vault.on("delete", (file: TAbstractFile) => this.entries.delete(file.path)));
  }

  /** Re-read one file: add/update it when it's a layout drawing, else drop it. */
  async refresh(file: TFile): Promise<void> {
    // Pin the path: a rename mutates `file.path` while the read is pending.
    const path = file.path;
    const group = layoutFolderOf(path, this.folders);
    const exists = () => file.path === path && this.plugin.app.vault.getAbstractFileByPath(path) instanceof TFile;
    if (!group || file.extension !== "md" || !exists()) {
      this.entries.delete(path);
      return;
    }
    // A drawing is recognised by its Drawing block, not the metadata cache,
    // which lags behind a rename.
    const content = await this.plugin.app.vault.cachedRead(file);
    const stored = extractSvg(content);
    const entry = stored ? layoutFromStoredSvg(path, stored, group.split("/").pop()!) : null;
    if (!entry || !exists()) {
      // Moved again or gone while being read: the later event owns the entry.
      if (!exists() && file.path !== path) return;
      this.entries.delete(path);
      return;
    }
    const active = activeSnapshot(extractSnapshots(content));
    this.entries.set(path, active ? { ...entry, exportSuffix: versionFileSuffix(active.name) } : entry);
  }

  /** The picker entries: folders in setting order, then by name, each with its vault link and export thumbnail. */
  list(): LayoutEntry[] {
    const { app } = this.plugin;
    const folders = this.folders;
    const rank = (path: string) => folders.indexOf(layoutFolderOf(path, folders) ?? "");
    return [...this.entries.values()]
      .sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name))
      .map((e) => {
        const file = app.vault.getAbstractFileByPath(e.id);
        if (!(file instanceof TFile)) return e;
        return { ...e, vaultLink: app.metadataCache.fileToLinktext(file, ""), thumbnail: this.thumbnailFor(file, e.exportSuffix) };
      });
  }

  /** The drawing's exported image, if it has one (the resource URL changes with the file's mtime). */
  private thumbnailFor(file: TFile, versionSuffix = ""): string | undefined {
    // The active version's image first; the plain one if that hasn't been exported yet.
    for (const suffix of new Set([versionSuffix, ""])) {
      for (const ext of ["png", "svg"] as const) {
        const exported = this.plugin.app.vault.getAbstractFileByPath(getCompanionPath(file.path, ext, this.plugin.settings, suffix));
        if (exported instanceof TFile) return this.plugin.app.vault.getResourcePath(exported);
      }
    }
    return undefined;
  }

  /**
   * Save a captured canvas as a new drawing in the first layout folder, under a
   * free name (never overwriting a file). The entry is listed at once, before
   * the file write lands, so the reopened picker already shows it.
   */
  async save(layout: CapturedLayout): Promise<TFile> {
    const { app } = this.plugin;
    const folder = this.folders[0];
    if (!folder) throw new Error("No layout folder is set (Sketch Editor settings → Layout folders)");
    const name = safeFileName(layout.name) || "Layout";
    const path = uniqueVaultPath((p) => !!app.vault.getAbstractFileByPath(p) || this.entries.has(p), folder, name, "", "md");
    const color = HEX_COLOR.test(layout.bg) && !WHITE.test(layout.bg) ? layout.bg : null;
    const bg = layout.bg === "gradient" && layout.bgGradient ? encodeGradientBg(layout.bgGradient) : color;
    const stored = setDrawingVersion(setCanvasBg(layout.svg, bg), this.plugin.manifest.version);
    const entry = layoutFromStoredSvg(path, stored, folder.split("/").pop()!);
    if (entry) this.entries.set(path, entry);
    try {
      if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
      const content = reconcileLinkedFiles(createDrawingTemplate(this.plugin.settings.compressDrawingData, stored), stored);
      const file = await app.vault.create(path, content);
      // Export per the folder's settings so the picker gets a rendered thumbnail.
      await this.plugin.api.exportDrawing(file.path).catch(() => undefined);
      return file;
    } catch (err) {
      this.entries.delete(path);
      throw err;
    }
  }
}
