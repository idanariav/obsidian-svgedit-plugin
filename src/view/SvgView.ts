import {
  TextFileView,
  WorkspaceLeaf,
  Platform,
  TFile,
  Scope,
  setIcon,
  Notice,
} from "obsidian";
import SvgEditor from "svgedit-editor";
import type { EditorHostApi } from "../../svgedit-dist/hostApi";
import { createSvgeditLogSink } from "../debug/svgeditLogSink";
import type SvgPlugin from "../main";
import { extractSvg, replaceSvg, reconcileLinkedFiles, getCanvasBg, setCanvasBg, getDrawingVersion, setDrawingVersion, encodeGradientBg, decodeGradientBg, parseGradientElement, isEmptyDrawing, isUnreadableDrawing, isTruncatedDrawing, namespaceSvgIds, extractSnapshots, replaceSnapshots, genSnapshotId, type DrawingSnapshot } from "../data/SvgData";
import { manualSnapshots, pruneExpiredSnapshots, addSnapshot, keepOriginal, activeSnapshot, setActiveSnapshot, versionNameError } from "../data/versions";
import { renameVersionExports, removeVersionExports } from "../fileSync";
import { runMigrations } from "../data/migrations";
import { refreshLockedEmbeds } from "../data/lockedEmbeds";
import { putBackup, getBackup, deleteBackup } from "../data/drawingBackup";
import { RestoreBackupModal } from "../modals/RestoreBackupModal";
import { VersionsModal } from "../modals/VersionsModal";
import { VIEW_TYPE_SVG, EMPTY_SVG, MAX_DRAWING_SNAPSHOTS } from "../constants";
import { autoExport, type ExportVersion } from "../export/exporter";
import { resolveEffectiveSettings } from "../data/frontmatter";
import type {
  UserShapeStore,
  ClassLibraryEntry,
  CanvasPreset,
  UiMode,
} from "../settings/defaults";
import { listFonts, saveFont } from "../data/fontVault";
import type { CapturedLayout } from "../layouts/layoutLibrary";
import type { EditorCommands } from "../editorCommands/items";

/** svgedit's host API (vendored from the fork's release as svgedit-dist/hostApi.d.ts,
 *  and checked there against the real Editor). The four lifecycle/diagnostic hooks
 *  are optional here: bundles older than the fork's host API don't carry them, so
 *  call sites keep their `?.` guards. */
type OptionalHooks = "activate" | "destroy" | "setDebugLogger" | "setLogSink";
type SvgEditorInstance = Omit<EditorHostApi, OptionalHooks> & Partial<Pick<EditorHostApi, OptionalHooks>>;


export class SvgView extends TextFileView {
  readonly plugin: SvgPlugin;

  private editorContainer!: HTMLElement;
  /** Topbar save button; its red `.svg-plugin-dirty` state mirrors `dirty`. */
  private saveBtn: HTMLElement | null = null;
  private svgEditor: SvgEditorInstance | null = null;
  /** True only once svgEditor.init() has resolved. `svgEditor` itself goes
   *  non-null the instant the editor is constructed, well before init()
   *  finishes — setViewData must not treat construction as readiness, or a
   *  setViewData that lands during init() (the file is already cached, so no
   *  disk read delays it — e.g. the markdown⇄SVG toggle on the same leaf)
   *  calls loadFromString on a not-yet-initialized editor. That's a silent
   *  no-op, but hasLoadedContent still flips true, disarming the "never
   *  persist an un-loaded canvas" guard and letting the next save overwrite
   *  the file with svgedit's blank default canvas. */
  private editorReady = false;

  /** Timestamped action log for diagnosing hard-to-reproduce editor bugs (see
   *  src/debug/debugLog.ts); a no-op unless "Debug logging" is on in settings.
   *  Every line is tagged with this view's file path so events interleave
   *  correctly when multiple drawings are open. `plugin.debugLog` is optional
   *  here only to tolerate the lightweight fake plugin used by unit tests. */
  private log(event: string, detail?: Record<string, unknown>): void {
    this.plugin.debugLog?.log(event, { file: this.file?.path, ...detail });
  }

  private currentData = "";
  /** Saved drawing-versioning snapshots (see docs on DrawingSnapshot). Kept
   *  in memory as the authoritative copy — mutated by the snapshot CRUD
   *  methods below, then persisted through the normal save pipeline like the
   *  live canvas itself, rather than a separate direct-write path. */
  private snapshots: DrawingSnapshot[] = [];
  private pendingSvg: string | null = null;
  /** Canvas background color awaiting an editor that isn't initialized yet;
   *  paired with pendingSvg and applied once init delivers the drawing. */
  private pendingBg: string | null = null;
  /** The pending drawing as its file holds it, for keepOriginalIfStripped. */
  private pendingStored: string | null = null;
  /** Whether the pending content (delivered once the editor inits) must be
   *  persisted — set when a backup was restored before the editor was ready. */
  private pendingDirty = false;
  private isLoading = false;
  /** Set when the canvas has unsaved edits since the last save; cleared by a
   *  successful save. Drives the topbar dirty indicator and the autosave timer.
   *  NB: deliberately named `svgDirty`, not `dirty` — TextFileView already owns a
   *  `dirty` field, and shadowing it crosses our save bookkeeping with Obsidian's. */
  private svgDirty = false;
  /** Pending edit-triggered autosave timeout, or null when none is armed.
   *  Demand-armed from setDirty(true); cleared on the view lifecycle. */
  private autosaveTimer: number | null = null;
  /** Concurrency lock: true while a save is writing. Only runSave() mutates it.
   *  Every other save path checks it so saves never overlap. NB: named `svgSaving`,
   *  not `saving` — TextFileView.save() bails immediately when its own `this.svgSaving`
   *  is truthy, so shadowing it would make every super.save() a silent no-op (the
   *  file would never be written). */
  private svgSaving = false;
  /** Set when an edit lands while a save is in flight, so the save knows not to
   *  clear the svgDirty flag (the new edit still needs flushing). */
  private dirtyDuringSave = false;
  /** True when the companion PNG/SVG export is behind the live canvas. Lets a
   *  settle event (switch-away / close) re-export even if a cheap markdown-only
   *  autosave already cleared `dirty`. */
  private companionStale = true;
  /** Unsaved edits the canvas held when the file changed under it, until a load succeeds and they are kept as a version. */
  private unsavedSvg: string | null = null;
  /** The canvas was reloaded from the file and not edited since: a save writes the file's drawing back as it is, not the
   *  editor's serialization of it, which another tab of the drawing would take for a change. */
  private showsFileDrawing = false;
  /** Incremented on every load; lets setViewData detect and discard stale clear() loads. */
  private loadGen = 0;
  /** True once the real drawing for the current file has actually been loaded
   *  into the canvas. Until then the canvas holds clear()'s EMPTY_SVG, so it must
   *  never be serialized back to the file (that's the empty-revert data loss). */
  private hasLoadedContent = false;
  /** Set while the current file's drawing could not be loaded, so the canvas shows something else (blank, or the
   *  previous drawing). Nothing may be read from the canvas or written from it until a load succeeds. */
  private loadFailed = false;
  /** Last theme applied to svgedit's root. Lets the theme-class MutationObserver
   *  distinguish real theme changes from other class changes (e.g. `.open`) and
   *  ignore our own programmatic "auto"-follow updates. */
  private lastTheme: "light" | "dark" = "light";
  /** Set by fileSync.ts's vault "delete" handler right before it detaches this
   *  leaf, so the unload-time save flush below doesn't try to write (or export
   *  companions for) a file that's already gone — see markFileDeleted(). */
  private fileDeleted = false;
  /** Last mode logged via the modeChange listener below, so a redundant
   *  dispatch (setMode() fires unconditionally even when the mode doesn't
   *  actually change) doesn't produce a duplicate log line. */
  private lastLoggedMode: string | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: SvgPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string { return VIEW_TYPE_SVG; }
  getDisplayText(): string { return this.file?.basename ?? "SVG Drawing"; }
  getIcon(): string { return "pencil"; }

  async onload(): Promise<void> {
    // TextFileView subscribes to the file's changes here. Without it a second tab of a drawing never hears what the
    // first one saved, and its next save writes the old drawing back over the file.
    super.onload();
    this.contentEl.empty();
    this.contentEl.addClass("svg-plugin-view");

    // View actions live in Obsidian's own header (still Obsidian DOM, so global
    // shortcuts keep working). addAction() prepends, so register in reverse.
    this.addAction("history", "Drawing versions", () => new VersionsModal(this.plugin, this).open());
    // Save icon gets a small dot (`.svg-plugin-dirty`) while there are unsaved edits.
    this.saveBtn = this.addAction("save", "Save drawing", () => void this.save());
    this.addAction("code", "Edit as Markdown", () => this.switchToMarkdown());

    this.editorContainer = this.contentEl.createDiv("svg-plugin-editor-container");
    // Obsidian mobile opens the side drawers on a horizontal swipe anywhere in a view,
    // so dragging a slider or drawing a stroke left/right opened a drawer. Its
    // swipe detector skips touches that start under `data-ignore-swipe`, the attribute
    // Obsidian's own Canvas view sets on its wrapper.
    this.editorContainer.dataset.ignoreSwipe = "true";

    // Obsidian's built-in "Save current file" (Mod+S) command does not route
    // through a custom TextFileView's save() override, so the keyboard shortcut
    // would persist the drawing without ever clearing the dirty indicator. A
    // view-scoped handler (active while this view is focused) runs our own
    // save() instead; returning false suppresses the default save command so it
    // doesn't double-fire. (Same Obsidian limitation the Excalidraw plugin works
    // around with its own scoped Ctrl+S handler.)
    this.scope = new Scope(this.app.scope);
    this.scope.register(["Mod"], "s", () => {
      void this.save();
      return false;
    });

    // Tie the edit-triggered autosave timer to the view lifecycle so a pending
    // flush can't fire after the view is gone.
    this.register(() => this.clearAutosaveTimer());

    // Flush when the user switches away to another leaf/pane while this drawing
    // has unsaved edits (the same-tab file switch and teardown paths cover the
    // other transitions). Per-view registration auto-unregisters on unload.
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf === this.leaf) {
          // We are now the active leaf. Obsidian's pane switch doesn't
          // necessarily click inside our editor's own container, but that's
          // the only thing svgedit itself watches to know which mounted
          // editor should handle document-level shortcuts/paste — without
          // this, Ctrl+V after switching panes keeps targeting whichever
          // drawing was last clicked into, not the one now on screen.
          this.svgEditor?.activate?.();
          return;
        }
        if (!this.svgDirty) return;                  // nothing to flush (spurious fire)
        if (!this.hasLoadedContent || this.isLoading) return; // still loading
        if (!this.svgEditor || !this.file) return;
        void this.settleFlush();
      }),
    );

    try {
      await this.initEditor();
    } catch (e) {
      console.error("[Sketch Editor] Failed to init editor:", e);
      this.log("editor-init-fail", { error: String(e) });
      this.editorContainer.setText(`SVG editor failed to load: ${(e as Error).message}`);
    }
  }

  private async initEditor(): Promise<void> {
    this.log("editor-init-start");
    // svgedit ships as a single self-contained ESM bundle that esbuild inlines
    // into this plugin's main.js (see esbuild.config.mjs `alias`). It carries its
    // own CSS, icons and extensions, so there's nothing to fetch from disk — we
    // just instantiate the imported constructor. CSS is injected into
    // document.head by the bundle itself on init (see scopeInjectedCss below).
    const EditorCtor = SvgEditor as new (el: HTMLElement) => SvgEditorInstance;

    this.svgEditor = new EditorCtor(this.editorContainer);
    this.svgEditor.setConfig({
      no_save_warning: true,
      initTool: "select",
      // Hide svgedit's drawing-name field in the top bar — Obsidian already shows
      // the file name in the view header / tab, so the in-editor title is redundant.
      hideTitle: true,
      // Apply the persisted editor theme (the user's last in-editor choice, or
      // Obsidian's current mode when set to "auto"). Passing it as a pref — rather
      // than toggling the class after init — keeps svgedit's stored `theme` pref
      // in sync with the applied class, so the ext-theme-toggle works first-click.
      theme: this.resolveInitialTheme(),
      // Desktop layout, touch-first tablet shell or view-first mobile shell,
      // chosen per platform (PC vs. mobile) in the plugin settings.
      uiMode: this.resolveUiMode(),
      // The plugin settings own how smart snapping starts (over svgedit's stored toggle).
      smart_snapping: this.plugin.settings.smartSnapping ? "on" : "off",
      // The plugin settings own the UI mode, so hide the menu's own toggle.
      hideTabletToggle: true,
      // Route the editor's custom palette + saved shape library through the
      // plugin's data store (data.json) instead of svgedit's own localStorage,
      // so these customizations persist across plugin updates and sync with the
      // vault. Reads are synchronous (settings are already loaded); writes are
      // fire-and-forget saves of the full state on every edit.
      userDataAdapter: {
        getPalette: () => this.plugin.settings.paletteOverrides,
        setPalette: (overrides: Record<string, string>) => {
          this.plugin.settings.paletteOverrides = overrides;
          void this.plugin.saveSettings();
          this.plugin.reloadUserDataInAllViews();
        },
        getUserShapes: () => this.plugin.settings.userShapes,
        setUserShapes: (store: UserShapeStore) => {
          this.plugin.settings.userShapes = store;
          void this.plugin.saveSettings();
          this.plugin.reloadUserDataInAllViews();
        },
        getHotkeys: () => this.plugin.settings.hotkeyOverrides,
        setHotkeys: (overrides: Record<string, string[]>) => {
          this.plugin.settings.hotkeyOverrides = overrides;
          void this.plugin.saveSettings();
        },
        getFavorites: () => this.plugin.settings.favorites,
        setFavorites: (ids: string[]) => {
          this.plugin.settings.favorites = ids;
          void this.plugin.saveSettings();
        },
        getClasses: () => this.plugin.settings.classLibrary,
        setClasses: (classes: ClassLibraryEntry[]) => {
          this.plugin.settings.classLibrary = classes;
          void this.plugin.saveSettings();
          this.plugin.reloadUserDataInAllViews();
        },
        getDefaultClasses: () => this.plugin.settings.defaultClasses,
        setDefaultClasses: (defaults: Record<string, string>) => {
          this.plugin.settings.defaultClasses = defaults;
          void this.plugin.saveSettings();
        },
        getBrushes: () => this.plugin.settings.brushSlots,
        setBrushes: (slots: Record<string, Record<string, unknown>>) => {
          this.plugin.settings.brushSlots = slots;
          void this.plugin.saveSettings();
        },
        getCanvasPresets: () => this.plugin.settings.canvasPresets,
        setCanvasPresets: (presets: CanvasPreset[]) => {
          this.plugin.settings.canvasPresets = presets;
          void this.plugin.saveSettings();
        },
        // Layouts are drawings in the layout folders (layoutLibrary.ts), so
        // they follow renames, edits and deletes; "Save current" creates one.
        getCanvasLayouts: () => this.plugin.layoutLibrary.list(),
        saveCanvasLayout: (layout: CapturedLayout) =>
          this.plugin.layoutLibrary.save(layout).then(
            (file) => { new Notice(`Saved layout as ${file.path}`); },
            (e: unknown) => { new Notice(`Could not save layout: ${(e as Error).message}`); },
          ),
        // Fonts live as .woff2 files in a synced vault folder (not data.json),
        // so they sync like any vault content. Async because vault I/O is async;
        // svgedit's fontStore already awaits these.
        getFonts: () =>
          listFonts(this.app.vault, this.plugin.settings.fontsFolder),
        saveFont: (family: string, woff2Base64: string) =>
          saveFont(
            this.app.vault,
            this.plugin.settings.fontsFolder,
            family,
            woff2Base64,
          ),
      },
      // Leave the side panel closed by default (a "PANEL" handle on the right
      // edge), matching the native svgedit UI; the handle toggles it open.
      showlayers: false,
      // Every built-in svgedit feature is on (the same tools and right-hand panels as
      // the native UI, including ones added later) except ext-opensave, which needs
      // the browser's file-system access that Obsidian's context does not have.
      disabledFeatures: ["opensave"],
    });

    await this.svgEditor.init();
    this.editorReady = true;
    this.log("editor-init-done");
    this.scopeInjectedCss();
    // If this view is already the active leaf when init finishes (e.g. it was
    // just opened), mark its editor active — matches the active-leaf-change
    // handler below, which only fires on a *subsequent* leaf switch.
    if (this.app.workspace.getActiveViewOfType(SvgView) === this) this.svgEditor.activate?.();

    this.setupThemeSync();
    // Drive svgedit's visibility-snapshot logger off the existing "Debug
    // logging" setting rather than adding a second toggle (see
    // setDebugLogger's doc in the fork's Editor.js). The sink forwards each
    // changed snapshot into this same debug log. Optional-chained: absent on
    // older bundles.
    this.svgEditor.setDebugLogger?.(
      this.plugin.settings.debugLogging ? (event, detail) => this.log(event, detail) : null,
    );
    // svgedit's own warnings/errors go to the same log. Always installed:
    // DebugLog.log re-checks the "Debug logging" setting on every call, so the
    // toggle needs no refresh here.
    this.svgEditor.setLogSink?.(
      createSvgeditLogSink(this.plugin.debugLog, () => this.plugin._loaded !== false),
    );

    // `documentChanged` fires once per real change to the drawing (a step, an
    // undo / redo, an edit outside the history), never for one that changed
    // nothing nor for loading (svgedit's core/document-changes.ts). The editor's
    // own `changed` event is a UI refresh: it also fired for drags that went
    // nowhere, which marked untouched drawings dirty, and could miss an edit
    // whose code forgot to raise it. svgCanvas.bind() is backed by a native
    // EventTarget, so this coexists with svgedit's own bindings.
    this.svgEditor.svgCanvas.bind("documentChanged", (_win: unknown, detail: unknown) => {
      // Just flag the edit; the edit-triggered autosave timer (and the explicit
      // flushes on switch-away / toggle / close / file-switch) own the actual
      // save+export. We deliberately don't save on every change — that would
      // re-run the PNG export constantly. setDirty arms the autosave timer.
      if (!this.isLoading) {
        this.log("svg-changed", {
          cause: (detail as { cause?: string } | undefined)?.cause,
          bytes: this.svgEditor?.svgCanvas.getSvgString().length,
        });
        this.setDirty(true);
      }
    });

    // Discrete tool/mode transitions (e.g. "select" -> "pathedit", or a
    // locked pen tool re-arming itself after committing a path). Unlike
    // svg-changed above (fires once per edit, already high-volume), this is
    // cheap and low-frequency, and it's exactly the signal that was missing
    // when diagnosing a bug caused by a specific tool/mode sequence — with
    // only "svg-changed" + byte counts, that has to be reconstructed from
    // source instead of read straight off the log.
    //
    // modeChange is a single CustomEvent svgedit reuses (not recreates) for
    // every setMode() call on a given instance, dispatched on `document` —
    // so with several editors open at once, every instance's listener would
    // otherwise fire for every other instance's mode changes too. Comparing
    // by identity against this instance's own svgCanvas.modeEvent keeps this
    // view's log scoped to its own file.
    const { svgCanvas } = this.svgEditor;
    this.registerDomEvent(document, "modeChange" as keyof DocumentEventMap, (evt: Event) => {
      if (evt !== svgCanvas.modeEvent) return;
      const mode = svgCanvas.getMode();
      if (mode === this.lastLoggedMode) return;
      this.log("mode-change", { from: this.lastLoggedMode, to: mode, locked: svgCanvas.getToolLocked() });
      this.lastLoggedMode = mode;
    });

    // Deliver SVG that arrived before the editor was ready
    if (this.pendingSvg !== null) {
      const svg = this.pendingSvg;
      const bg = this.pendingBg;
      const stored = this.pendingStored ?? "";
      this.pendingSvg = null;
      this.pendingBg = null;
      this.pendingStored = null;
      const gen = this.loadGen;
      const loaded = await this.loadDrawing(svg, bg, stored, gen);
      if (loaded === false) this.failLoad();
      // A backup restored before init must be written back to the empty file.
      if (loaded && this.pendingDirty) {
        this.pendingDirty = false;
        this.setDirty(true);
      }
    }
  }

  /**
   * Put a stored drawing on the canvas: true once it is there, false when the editor refuses it, null when a newer load
   * (`gen`) took over meanwhile. `stored` is the drawing as its file holds it (keepOriginalIfStripped).
   */
  private async loadDrawing(svg: string, bg: string | null, stored: string, gen: number): Promise<boolean | null> {
    const editor = this.svgEditor;
    if (!editor) return null;
    this.isLoading = true;
    try {
      // `noAlert` makes a refused drawing reject (without it the editor alerts and resolves, and the previous canvas
      // would pass for this drawing). It also mutes the editor's report of removed content, which is said here.
      await editor.loadFromString(svg, { noAlert: true });
      if (this.loadGen !== gen) return null;
      // Restore after load; svgedit's loadFromString doesn't touch the
      // background. Always apply explicitly (falling back to white), even
      // when this drawing has no stamped bg: svgedit persists `bkgd_color`
      // to the shared window.localStorage (see EditorStartup.js), so a
      // fresh editor instance does NOT reliably start from white — it can
      // inherit whatever color a different drawing left behind in an
      // earlier session/pane. Skipping the call here left that leaked
      // color as this drawing's baseline, so undoing this session's first
      // background edit "restored" the other drawing's color instead of
      // this one's true original (white).
      this.applyCanvasBg(bg ?? "#ffffff");
      this.keepOriginalIfStripped(stored);
      this.markLoaded();
      return true;
    } catch (e) {
      if (this.loadGen !== gen) return null;
      console.error("[Sketch Editor] drawing failed to load:", e);
      this.log("load-fail", { error: String(e) });
      return false;
    } finally {
      // Only release the loading guard if a newer call hasn't already taken over.
      if (this.loadGen === gen) this.isLoading = false;
    }
  }

  private markLoaded(): void {
    this.hasLoadedContent = true;
    this.loadFailed = false;
    this.contentEl.querySelector(".svg-plugin-load-failed")?.remove();
  }

  /** The file's drawing could not be loaded: cover the editor, and write nothing until a load succeeds. */
  private failLoad(): void {
    this.hasLoadedContent = false;
    this.loadFailed = true;
    this.clearAutosaveTimer();
    this.setDirty(false);
    this.companionStale = false;
    if (this.contentEl.querySelector(".svg-plugin-load-failed")) return;
    this.contentEl.createDiv("svg-plugin-load-failed").createEl("p", {
      text:
        "This drawing could not be opened. The file has not been changed. " +
        "Use \"Edit as Markdown\" to repair it, or restore a saved version from \"Drawing versions\".",
    });
  }

  /** Say why an action on the canvas is refused after a failed load. */
  private refuseUnloaded(): boolean {
    if (this.loadFailed) new Notice("This drawing could not be opened, so it cannot be changed.");
    return this.loadFailed;
  }

  /** Single place that mutates `dirty`, so the topbar save button's red state
   *  always tracks it. An edit (`value === true`) arriving while a save is in
   *  flight is recorded in `dirtyDuringSave` instead of mutating `dirty`, so the
   *  running save won't clear it away — runSave's `finally` re-arms the timer. */
  private setDirty(value: boolean): void {
    if (value) this.showsFileDrawing = false;
    if (value && this.svgSaving) { this.dirtyDuringSave = true; return; }
    this.svgDirty = value;
    if (value) this.companionStale = true;
    this.saveBtn?.toggleClass("svg-plugin-dirty", value);
    if (value) this.scheduleAutosave();
  }

  /** Edit-triggered autosave. Armed from setDirty(true) and counted from the
   *  user's last edit (not a fixed wall clock), so a drawing flushes ~N seconds
   *  after they stop drawing. A safety net against losing in-progress work to a
   *  crash — switching away, toggling view and closing/switching files flush on
   *  their own. Disabled when the interval is 0. */
  private scheduleAutosave(): void {
    const seconds = this.plugin.settings.autosaveSeconds;
    if (!seconds || seconds <= 0) return;
    // Already armed: don't reset on every edit, or continuous drawing would
    // starve the save indefinitely. The first edit since the last flush wins.
    if (this.autosaveTimer !== null) return;
    this.log("autosave-scheduled", { seconds });
    this.autosaveTimer = window.setTimeout(() => {
      this.autosaveTimer = null;
      if (this.svgDirty && this.hasLoadedContent && this.svgEditor && this.file && !this.svgSaving) {
        this.log("autosave-fired");
        void this.autosaveFlush();
      } else if (this.svgDirty) {
        // Blocked (a save is in flight) but still dirty — retry shortly.
        this.log("autosave-blocked-retry");
        this.autosaveTimer = window.setTimeout(() => {
          this.autosaveTimer = null;
          this.scheduleAutosave();
        }, 1000);
      }
    }, seconds * 1000);
  }

  private clearAutosaveTimer(): void {
    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }
  }

  /** The autosave path: a cheap markdown + backup write, no companion export
   *  (PNG/SVG re-rasterization is deferred to settle events). */
  private async autosaveFlush(): Promise<void> {
    if (this.svgSaving || !this.hasLoadedContent) return;
    await this.runSave({ export: false });
  }

  /** The svgedit bundle injects its stylesheet into document.head on init. That
   *  stylesheet declares its CSS variables on `:root, .svg_editor`, so the
   *  `:root` half leaks svgedit's legacy aliases (e.g. --link-color) onto
   *  Obsidian's document root and restyles Obsidian's own UI. Drop the `:root`
   *  selector from the variable block — the same vars on `.svg_editor` keep the
   *  editor fully themed. Idempotent: safe to run after every view's init. */
  private scopeInjectedCss(): void {
    const style = document.querySelector<HTMLStyleElement>("style[data-svgedit-css]");
    if (!style) return;
    const scoped = style.textContent?.replace(/:root,\s*(\.svg_editor)/g, "$1");
    if (scoped && scoped !== style.textContent) style.textContent = scoped;
  }

  /** Re-read the custom palette + saved shapes from the plugin store and
   *  re-render them. Called when another view edited them. No-op until init. */
  reloadUserData(): void {
    this.svgEditor?.reloadUserData();
  }

  /** Re-apply the configured theme to a live editor (called when the default
   *  theme is changed from the settings tab). */
  refreshThemeFromSettings(): void {
    this.applyTheme(this.resolveInitialTheme());
  }

  /** Re-apply the "Debug logging" setting's snapshot-logger state to a live
   *  editor (called when the setting is toggled from the settings tab). */
  refreshDebugLoggerFromSettings(): void {
    this.svgEditor?.setDebugLogger?.(
      this.plugin.settings.debugLogging ? (event, detail) => this.log(event, detail) : null,
    );
  }

  /** The theme to apply when the editor opens: the user's explicit persisted
   *  choice, or Obsidian's current mode when set to "auto". */
  private resolveInitialTheme(): "light" | "dark" {
    const pref = this.plugin.settings.editorTheme;
    if (pref === "light" || pref === "dark") return pref;
    return document.body.classList.contains("theme-dark") ? "dark" : "light";
  }

  /** svgedit's UI shell for this platform's configured UI mode (PC vs. mobile). */
  private resolveUiMode(): UiMode {
    return Platform.isMobile
      ? this.plugin.settings.uiModeMobile
      : this.plugin.settings.uiModeDesktop;
  }

  /** svgedit's root element, which carries the theme-light / theme-dark class. */
  private getEditorRoot(): HTMLElement | null {
    const root = this.svgEditor?.$svgEditor
      ?? this.editorContainer.querySelector(".svg_editor");
    return root instanceof HTMLElement ? root : null;
  }

  /** Wire up two-way theme syncing:
   *  - A MutationObserver persists the user's in-editor theme toggle so it
   *    survives switching files / restarting Obsidian.
   *  - While the theme is "auto", follow Obsidian's light/dark mode live. */
  private setupThemeSync(): void {
    const root = this.getEditorRoot();
    if (!root) return;
    this.lastTheme = root.classList.contains("theme-dark") ? "dark" : "light";

    const observer = new MutationObserver(() => {
      const theme = root.classList.contains("theme-dark") ? "dark" : "light";
      // Ignore non-theme class changes (e.g. the `.open` side-panel toggle) and
      // our own programmatic "auto"-follow updates (which set lastTheme first).
      if (theme === this.lastTheme) return;
      this.lastTheme = theme;
      // A real theme change here means the user clicked the in-editor toggle —
      // persist it as their explicit choice so it survives reopening / restarts.
      if (this.plugin.settings.editorTheme !== theme) {
        this.plugin.settings.editorTheme = theme;
        void this.plugin.saveSettings();
      }
    });
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    this.register(() => observer.disconnect());

    this.registerEvent(
      this.app.workspace.on("css-change", () => {
        if (this.plugin.settings.editorTheme !== "auto") return;
        this.applyTheme(document.body.classList.contains("theme-dark") ? "dark" : "light");
      }),
    );
  }

  /** Programmatically set svgedit's theme for the "auto" Obsidian-follow path.
   *  Updating lastTheme before mutating the class makes the observer treat the
   *  resulting change as our own and skip persisting it. */
  private applyTheme(theme: "light" | "dark"): void {
    if (!this.svgEditor) return;
    const root = this.getEditorRoot();
    if (!root || this.lastTheme === theme) return;
    this.lastTheme = theme;
    this.svgEditor.configObj.pref("theme", theme);
    root.classList.toggle("theme-dark", theme === "dark");
    root.classList.toggle("theme-light", theme === "light");
  }

  private async switchToMarkdown(): Promise<void> {
    const file = this.file;
    if (!file) return;
    // Persist the current drawing before leaving the SVG view.
    await this.save();
    // Bypass the setViewState patch for this one call so Obsidian opens the
    // file as a plain markdown view instead of redirecting back to SVG.
    this.plugin.bypassLeaves.add(this.leaf);
    // Remember this is a deliberate markdown view so the file-open fallback
    // doesn't bounce it straight back to the editor.
    this.plugin.markdownModeLeaves.set(
      (this.leaf as unknown as { id?: string }).id ?? file.path,
      file.path,
    );
    await this.leaf.setViewState({ type: "markdown", state: { file: file.path } });
  }

  // ── TextFileView interface ─────────────────────────────────────────────────

  /** `clear` is false when the file changed under this view: another tab of the drawing, an API edit, a sync. */
  async setViewData(data: string, clear: boolean): Promise<void> {
    this.log("view-load", { bytes: data.length });
    const external = !clear && this.hasLoadedContent;
    if (external) {
      // Only the note around the drawing or its versions changed: take them, the canvas and its undo history stay.
      if (extractSvg(data) === extractSvg(this.currentData)) {
        this.currentData = data;
        this.snapshots = pruneExpiredSnapshots(extractSnapshots(data), this.plugin.settings.autoVersionKeepDays);
        return;
      }
      if (this.svgDirty) this.unsavedSvg ??= this.currentSvg();
      // The canvas holds the old drawing until the new one is on it: nothing may be written from it meanwhile.
      this.hasLoadedContent = false;
      this.clearAutosaveTimer();
      this.setDirty(false);
    }
    this.currentData = data;
    // Expired automatic versions go now; the next save writes the list without them.
    this.snapshots = pruneExpiredSnapshots(extractSnapshots(data), this.plugin.settings.autoVersionKeepDays);
    const gen = ++this.loadGen; // uniquely identifies this load
    const unreadable = isUnreadableDrawing(data);
    let stored = extractSvg(data) ?? EMPTY_SVG;

    // Recovery net: the saved drawing is empty but a non-empty backup from a
    // previous session exists — the empty-revert bug (or a sync conflict/crash)
    // likely struck. Offer to restore rather than silently loading blank.
    let restored = false;
    if (this.file && isEmptyDrawing(stored) && !isTruncatedDrawing(data)) {
      const backup = await getBackup(this.file.path);
      if (this.loadGen !== gen) return;
      if (backup && !isEmptyDrawing(backup)) {
        const choice = await new Promise<"restore" | "discard" | "cancel">((resolve) =>
          new RestoreBackupModal(this.app, this.file!.basename, resolve).open(),
        );
        if (this.loadGen !== gen) return;
        if (choice === "restore") {
          stored = backup;
          restored = true;
        } else if (choice === "discard" && !unreadable) {
          void deleteBackup(this.file.path);
        }
      }
    }

    if (unreadable && !restored) {
      this.pendingSvg = null;
      this.failLoad();
      return;
    }

    // The per-drawing canvas background and plugin version are stashed on the
    // saved root <svg>. Pull the background out, run any migrations this
    // drawing hasn't seen yet (based on the version it was last saved with),
    // then strip both before handing the SVG to the editor, so the live
    // canvas (and its exports) never carry our bookkeeping attributes.
    const { svg: raw, bg } = this.stripBookkeeping(stored);
    // Locked imports are re-baked from their source on every open so a drawing
    // always reflects the latest version of what it embeds.
    const embedded = await refreshLockedEmbeds(this.app, raw, this.file?.path ?? "");
    if (this.loadGen !== gen) return; // a newer load superseded us during the re-bake
    // Namespace this drawing's element ids so its paint references (url(#id),
    // href, filter, …) can't bind to a same-id element in another drawing open in
    // the same document — the cause of the second pane rendering with no fill.
    const svg = namespaceSvgIds(embedded, this.file?.path ?? "");

    if (this.svgEditor && this.editorReady) {
      const loaded = await this.loadDrawing(svg, bg, stored, gen);
      if (loaded === false) this.failLoad();
      if (loaded) this.showsFileDrawing = external;
      // A restored backup must be written back to the (empty) file.
      if (loaded && restored) this.setDirty(true);
      if (loaded && this.unsavedSvg) await this.keepUnsavedEdits(this.unsavedSvg);
    } else {
      this.pendingSvg = svg;
      this.pendingBg = bg;
      this.pendingStored = stored;
      this.pendingDirty = restored;
    }
  }

  /** Keep the edits the file's new drawing just replaced on the canvas as a version, and write it at once. */
  private async keepUnsavedEdits(svg: string): Promise<void> {
    this.unsavedSvg = null;
    const name = `Unsaved edits ${new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, ".")}`;
    this.snapshots = addSnapshot(this.snapshots, name, svg, { auto: true });
    this.log("external-change-kept-edits", { version: name });
    new Notice(`This drawing was changed elsewhere. Your unsaved edits are saved as version "${name}".`, 15000);
    this.setDirty(true);
    await this.save();
  }

  getViewData(): string {
    // Until the real drawing has loaded, the canvas holds clear()'s EMPTY_SVG.
    // Return the last-known file content instead, so any save during the load
    // window is a no-op rather than overwriting the file with blank.
    if (!this.svgEditor || !this.hasLoadedContent) return this.currentData;
    const svg = (this.showsFileDrawing ? extractSvg(this.currentData) : null)
      ?? this.stampCanvasBg(this.svgEditor.svgCanvas.getSvgString());
    // What the file holds once this is written: a later change to it is compared with this (setViewData).
    this.currentData = this.buildSavedContent(svg);
    return this.currentData;
  }

  /** Compose the full markdown to persist for the drawing block plus its
   *  auto-managed sibling sections: replaceSvg rebuilds the whole wrapper
   *  region and drops both "## Linked Files" and "## Versions" along the way,
   *  so both must be restored afterward. getViewData() is the only caller, so
   *  no write of the drawing can lose its saved versions. */
  private buildSavedContent(svg: string): string {
    const compress = this.plugin.settings.compressDrawingData;
    const withLinkedFiles = reconcileLinkedFiles(replaceSvg(this.currentData, svg, compress), svg);
    return replaceSnapshots(withLinkedFiles, this.snapshots, compress);
  }

  /** Stamp the editor's current canvas background and the running plugin
   *  version onto the SVG root before it's persisted (file save, IndexedDB
   *  backup, or the onunload snapshot) — so every write of this drawing
   *  records the plugin version that produced it, for migrations on a later
   *  open. White background (the default) is omitted, so unedited drawings
   *  don't gain the attribute and absence simply means white. */
  private stampCanvasBg(svg: string): string {
    return setDrawingVersion(setCanvasBg(svg, this.canvasBgToken()), this.plugin.manifest.version);
  }

  /** Inverse of stampCanvasBg: pull the persisted canvas background off a
   *  stored SVG, run any migrations its stamped plugin version hasn't seen
   *  yet, and strip both bookkeeping attributes so the SVG is ready to load
   *  into the editor. Shared by setViewData (loading the drawing on open)
   *  and restoreSnapshot (loading a saved version's SVG) — locked-embed
   *  re-baking and id namespacing are separate async/sync steps callers run
   *  afterward, since setViewData needs a load-generation check in between. */
  private stripBookkeeping(stored: string): { svg: string; bg: string | null } {
    const bg = getCanvasBg(stored);
    const storedVersion = getDrawingVersion(stored);
    const migrated = runMigrations(setCanvasBg(stored, null), storedVersion);
    return { svg: setDrawingVersion(migrated, null), bg };
  }

  /** The current canvas background as a single persist/export token: a CSS
   *  color, a `gradient:<base64>` token (svgedit keeps the gradient markup in
   *  the `bkgd_gradient` pref), or null when it's the default white. */
  private canvasBgToken(): string | null {
    const color = String(this.svgEditor?.configObj.pref("bkgd_color") ?? "");
    if (color === "gradient") {
      const gradientXml = String(this.svgEditor?.configObj.pref("bkgd_gradient") ?? "");
      return gradientXml ? encodeGradientBg(gradientXml) : null;
    }
    if (!color || /^(#fff(fff)?|white)$/i.test(color)) return null;
    return color;
  }

  /** Restore a persisted canvas-background token onto the live editor. Decodes
   *  a `gradient:<base64>` token back into a gradient element; otherwise treats
   *  the token as a plain color. */
  private applyCanvasBg(token: string): void {
    if (!this.svgEditor) return;
    const gradientXml = decodeGradientBg(token);
    if (gradientXml) {
      const el = parseGradientElement(gradientXml);
      if (el) {
        this.svgEditor.setBackground("gradient", "", el);
        // Electron caches the background rect's paint-server resolution against
        // the gradient's <defs> node. On reopen we restore the gradient right
        // after loadFromString — before the canvas has painted — so it resolves
        // against an unpainted canvas and sticks white. Re-apply once after the
        // first paint: svgedit recreates the <defs> node on every apply, forcing
        // a fresh resolution now that the canvas has rendered.
        requestAnimationFrame(() => this.svgEditor?.setBackground("gradient", "", el));
        return;
      }
    }
    this.svgEditor.setBackground(token, "");
  }

  clear(): void {
    this.currentData = "";
    // A new load lifecycle is starting; the canvas is about to become the empty
    // seed, so nothing must be persisted until setViewData/init delivers content.
    this.hasLoadedContent = false;
    this.pendingDirty = false;
    this.setDirty(false);
    // The drawing about to load matches its on-disk companion image (it was
    // exported on the last save), so nothing is stale until an edit lands.
    this.companionStale = false;
    this.loadFailed = false;
    this.unsavedSvg = null;
    this.showsFileDrawing = false;
    this.contentEl.querySelector(".svg-plugin-load-failed")?.remove();
    // Do NOT call loadFromString here.  Obsidian guarantees that setViewData()
    // is always called immediately after clear(), so we let setViewData own all
    // canvas updates.  Calling loadFromString(EMPTY_SVG) here and letting it
    // run un-awaited would race against setViewData's own loadFromString call
    // and could overwrite the correct drawing with a blank canvas.
    // Nothing to deliver until setViewData says what: an editor that finishes init while setViewData is still waiting
    // (backup prompt, embed re-bake) must not load a blank canvas and pass it off as this file's drawing.
    this.pendingSvg = null;
    this.pendingBg = null;
    this.pendingStored = null;
  }

  /**
   * The editor cannot keep everything a file may hold, and any write (closing the tab saves too) drops what it removed
   * on load. Keep `stored`, the file's drawing, as a version first, and say what was removed.
   */
  private keepOriginalIfStripped(stored: string): void {
    const removed = this.svgEditor?.svgCanvas.getLoadReport() ?? [];
    if (removed.length === 0) return;
    const kept = keepOriginal(this.snapshots, stored);
    const added = kept !== this.snapshots;
    this.snapshots = kept;
    const name = kept.find((s) => s.original && s.svg === stored)?.name;
    this.log("load-removed-content", { removed, version: name, added });
    const list = removed.map((r) => `${r.name} (${r.count})`).join(", ");
    new Notice(`Removed, as the editor cannot keep it: ${list}. The drawing as it was is saved as version "${name}".`, 15000);
  }

  /** Explicit/settle save: writes the markdown and refreshes the companion
   *  export. The public entry point for the save button, Mod+S, switchToMarkdown
   *  and insertSvgFragment; funnels through runSave so it can't overlap another
   *  save in flight. */
  async save(clear?: boolean): Promise<void> {
    // Never persist an un-loaded canvas: until the real drawing has loaded it
    // still holds clear()'s EMPTY_SVG, and writing it would blank the file.
    if (!this.hasLoadedContent) return;
    if (this.svgSaving) { this.dirtyDuringSave ||= this.svgDirty; return; }
    await this.runSave({ export: true, clear });
  }

  /** The single owner of the `saving` lock. Writes the markdown, refreshes the
   *  IndexedDB backup, and (when `export`) regenerates the companion PNG/SVG.
   *  Dirty is cleared only on a successful write AND only if no edit arrived
   *  while the write was in flight; a failure leaves the drawing dirty so the
   *  edit isn't lost. */
  private async runSave(opts: { export: boolean; clear?: boolean }): Promise<void> {
    this.svgSaving = true;
    this.dirtyDuringSave = false;
    const hadDirty = this.svgDirty;
    const start = Date.now();
    this.log("save-start", { export: opts.export, clear: !!opts.clear });
    try {
      await super.save(opts.clear);
      // Only clear dirty if no edit landed during the write (setDirty routed it
      // into dirtyDuringSave). Otherwise keep it dirty for the next flush.
      if (!this.dirtyDuringSave) {
        this.svgDirty = false;
        this.saveBtn?.toggleClass("svg-plugin-dirty", false);
      }
      if (this.svgEditor && this.file) {
        // Keep a non-empty backup so a future empty open can be recovered.
        const backupSvg = this.stampCanvasBg(this.svgEditor.svgCanvas.getSvgString());
        if (!isEmptyDrawing(backupSvg)) void putBackup(this.file.path, backupSvg);
      }
      if (opts.export) await this.exportCompanions();
      this.log("save-success", { ms: Date.now() - start });
    } catch (e) {
      // Don't swallow the edit: restore dirty so the next autosave retries.
      if (hadDirty) {
        this.svgDirty = true;
        this.saveBtn?.toggleClass("svg-plugin-dirty", true);
      }
      console.error("[Sketch Editor] save failed:", e);
      this.log("save-fail", { error: String(e) });
    } finally {
      this.svgSaving = false;
      // An edit arrived during the save — re-arm the autosave to flush it.
      if (this.svgDirty || this.dirtyDuringSave) {
        this.dirtyDuringSave = false;
        this.scheduleAutosave();
      }
    }
  }

  /** Regenerate the companion PNG/SVG. Deferred off the frequent autosave path
   *  to settle events (manual save / switch-away / close) so continuous drawing
   *  doesn't thrash the rasterizer. No-ops when companion export is disabled. */
  private async exportCompanions(): Promise<void> {
    if (!this.svgEditor || !this.file) return;
    try {
      const effective = resolveEffectiveSettings(this.app, this.file, this.plugin.settings);
      await autoExport(
        this.app, this.file,
        this.getExportSvgString() ?? this.svgEditor.svgCanvas.getSvgString(),
        this.plugin.settings,
        effective,
        this.getCanvasBgColor(),
        () => this.plugin.saveSettings(),
        this.activeVersion(),
      );
      this.companionStale = false;
    } catch (e) {
      console.error("[Sketch Editor] auto-export failed:", e);
      this.log("export-fail", { error: String(e) });
    }
  }

  /** A settle-event flush (switch-away): writes the markdown and refreshes the
   *  companion export. Runs even when a cheap autosave already cleared `dirty`,
   *  as long as the companion image is stale, so the PNG catches up on leave. */
  private async settleFlush(): Promise<void> {
    if (this.svgSaving || !this.hasLoadedContent) return;
    if (!this.svgDirty && !this.companionStale) return;
    await this.runSave({ export: true });
  }

  /** Wait (bounded) for an in-flight save to finish, so lifecycle teardown can
   *  flush and destroy the editor without racing a running save. */
  private async waitForSave(maxMs = 4000): Promise<void> {
    const start = Date.now();
    while (this.svgSaving && Date.now() - start < maxMs) {
      await new Promise((r) => window.setTimeout(r, 50));
    }
  }

  /** Flush the outgoing drawing on a same-leaf file switch (this tab opening a
   *  different file), which replaces the editor's content without unloading the
   *  view. With per-edit saving gone, this is what persists unsaved work on
   *  navigation — the periodic timer only covers staying on the same file. */
  async onUnloadFile(file: TFile): Promise<void> {
    this.log("file-switch");
    this.clearAutosaveTimer();
    // Let any in-flight autosave finish before we flush, so we don't race it.
    await this.waitForSave();
    if (!this.fileDeleted && (this.svgDirty || this.companionStale) && this.hasLoadedContent && this.svgEditor && this.file) {
      try { await this.runSave({ export: true }); } catch { /* best-effort */ }
    }
    await super.onUnloadFile(file);
  }

  /** Called by fileSync.ts's vault "delete" handler just before it detaches
   *  this leaf (see registerFileSyncHandlers), so onUnloadFile/onunload below
   *  don't try to flush a save to — or re-export companions for — a file that
   *  Obsidian no longer has. Without this, right-clicking the tab and choosing
   *  "Delete file" left the drawing open and unresponsive: the unload path
   *  awaited a write to a file the vault had just removed. */
  markFileDeleted(): void {
    this.fileDeleted = true;
  }

  /** Shared by onClose() and onunload() — see both call sites for why this
   *  needs to run from each independently rather than relying on just one.
   *  Idempotent: the `this.svgEditor` null-out at the end makes every guard
   *  above it a safe no-op on a second call, so it's harmless if Obsidian
   *  ends up invoking both for the same teardown. */
  /** The teardown in progress, if any. Obsidian fires onClose() and onunload()
   *  for the same leaf in the same tick; each used to run its own teardown, and
   *  both passed waitForSave() before either had started saving, so the drawing
   *  and its companion export were written twice at once. Both now await the one
   *  teardown. Cleared when it ends, so a view that is opened again (setViewData
   *  → initEditor) tears down afresh next time. */
  private teardownPromise: Promise<void> | null = null;

  private teardownEditor(): Promise<void> {
    this.teardownPromise ??= this.runTeardown().finally(() => { this.teardownPromise = null; });
    return this.teardownPromise;
  }

  private async runTeardown(): Promise<void> {
    this.clearAutosaveTimer();
    // Wait for any in-flight save before snapshotting/destroying the canvas, so
    // a running export can't read a torn-down editor.
    await this.waitForSave();
    // Snapshot the live SVG into currentData *before* nulling the editor.
    // This ensures getViewData() still returns the latest drawing if Obsidian
    // calls save() after teardown (e.g. when the user closes the tab quickly).
    // Skip when the real drawing never loaded — the canvas is the empty seed.
    if (!this.fileDeleted && this.svgEditor && this.file && this.hasLoadedContent) {
      this.getViewData(); // keeps what it composes in currentData
      try { await this.runSave({ export: true }); } catch { /* best-effort */ }
    }
    // Remove the editor's document-level listeners so a closed drawing can't
    // react to shortcuts/paste on a torn-down canvas or stay the "active" editor.
    try { this.svgEditor?.destroy?.(); } catch { /* best-effort */ }
    this.svgEditor = null;
    this.editorReady = false;
    this.editorContainer?.empty();
  }

  /** Fires when *this leaf* is closed (tab closed, pane merged, drawing
   *  navigated away from in a way that detaches the leaf) while Obsidian and
   *  the plugin otherwise stay loaded — the common case, and distinct from
   *  onunload() below, which Component's own teardown path calls but which
   *  per-leaf-close reliability isn't guaranteed for across Obsidian
   *  versions/scenarios. Without this override, a closed-but-not-fully-
   *  unloaded drawing could keep squatting document-level keyboard-shortcut/
   *  paste ownership (see svgedit's domScope.js `isActiveEditor`) — every
   *  *other* open drawing would then silently ignore Ctrl+C/Ctrl+V until the
   *  user clicked inside it, which is exactly what this was named for. */
  async onClose(): Promise<void> {
    this.log("view-close");
    await this.teardownEditor();
  }

  async onunload(): Promise<void> {
    this.log("view-unload");
    await this.teardownEditor();
  }

  /** fileSync.ts closes the tabs of a deleted drawing (closeLeavesForDeletedFile), so FileView's own handler, which
   *  super.onload() subscribes, must not run on the closed tab as well. */
  async onDelete(): Promise<void> {}

  // ── Public helpers ─────────────────────────────────────────────────────────

  getSvgString(): string | null {
    if (this.loadFailed) return null;
    return this.svgEditor?.svgCanvas.getSvgString() ?? null;
  }

  /** The editor's command registry (list / run) once the editor is ready, else null.
   *  Callers get closures, not the registry, so they can't reach past list/run. */
  editorCommands(): EditorCommands | null {
    const editor = this.svgEditor;
    if (!editor || !this.editorReady || this.loadFailed || !editor.commands) return null;
    return {
      list: () => editor.commands.list() as ReturnType<EditorCommands["list"]>,
      run: (id, params) => editor.commands.run(id, params),
    };
  }

  /** Serialize the drawing as a self-contained SVG for export. svgedit's plain
   *  getSvgString() forces the `apply` save-option off (keeping the persisted
   *  markdown lean), so it omits the @font-face / base64-image embedding that
   *  svgCanvasToString does under `apply`. The raster export path renders the
   *  SVG through an <img>, which has no access to the document's fonts, so
   *  without embedding, custom fonts fall back to a default family. We flip
   *  `apply` on just for this serialization and restore it. */
  getExportSvgString(): string | null {
    const canvas = this.svgEditor?.svgCanvas;
    if (!canvas || this.loadFailed) return null;
    const prev = canvas.getSvgOption().apply;
    canvas.setSvgOption("apply", true);
    try {
      return canvas.svgCanvasToString();
    } finally {
      canvas.setSvgOption("apply", prev);
    }
  }

  /** The editor's current canvas background as a token for the PNG exporter:
   *  a CSS color, or a `gradient:<base64>` token the exporter bakes into the
   *  SVG (a gradient can't be a ctx.fillStyle). Defaults to white so the export
   *  matches what the canvas shows rather than always being white. */
  getCanvasBgColor(): string {
    return this.canvasBgToken() ?? "#ffffff";
  }

  async insertSvgFragment(fragment: string): Promise<void> {
    if (!this.svgEditor) return;
    if (this.loadFailed) throw new Error("this drawing could not be opened");

    // An incremental, undoable edit — not a document reload — so the user's
    // selection/zoom/group context and undo history survive. svgCanvas fires
    // "changed" itself, which marks the drawing dirty via the binding in
    // onOpen (isLoading stays false on purpose).
    const inserted = this.svgEditor.svgCanvas.insertSvgFragment(fragment);
    if (!inserted) throw new Error("the SVG fragment could not be inserted");
    // A deliberate one-off insert — flush it now rather than waiting on the
    // periodic timer, so the embedded file can't be lost to a crash.
    this.setDirty(true);
    await this.save();
  }

  // ── Drawing versioning (saved snapshots) ───────────────────────────────────
  // Up to MAX_DRAWING_SNAPSHOTS saved snapshots the user can switch the live
  // canvas between and export individually. `this.snapshots` is the
  // authoritative in-memory list; every mutator below updates it then flushes
  // through the normal save() pipeline, so a snapshot edit can't be lost to a
  // crash any more than a canvas edit can.

  listSnapshots(): DrawingSnapshot[] {
    return this.snapshots;
  }

  /** The version the live canvas belongs to (last restored or saved as): exports carry its name. */
  activeVersion(): ExportVersion | undefined {
    const active = activeSnapshot(this.snapshots);
    return active ? { id: active.id, name: active.name } : undefined;
  }

  /** The live canvas in the same form a snapshot stores it (canvas background
   *  stamped on the root), so it can be shown next to saved versions. */
  currentSvg(): string | null {
    if (!this.svgEditor || this.loadFailed) return null;
    return this.stampCanvasBg(this.svgEditor.svgCanvas.getSvgString());
  }

  /** Make version `id` the active one (null: none), so the next export lands on its files. */
  private activate(id: string | null): void {
    this.snapshots = setActiveSnapshot(this.snapshots, id);
    this.log("version-active", { version: activeSnapshot(this.snapshots)?.name ?? null });
  }

  /** Save the live canvas as a new snapshot, which becomes the active version. Callers (VersionsModal) are
   *  responsible for only offering this action under MAX_DRAWING_SNAPSHOTS —
   *  at capacity, replaceSnapshot() is the way to save new content. Throws on a name versionNameError refuses. */
  async saveSnapshot(name: string): Promise<void> {
    if (this.refuseUnloaded()) return;
    if (!this.svgEditor || manualSnapshots(this.snapshots).length >= MAX_DRAWING_SNAPSHOTS) return;
    const error = versionNameError(name, this.snapshots);
    if (error) throw new Error(error);
    const svg = this.stampCanvasBg(this.svgEditor.svgCanvas.getSvgString());
    const id = genSnapshotId();
    this.snapshots = [
      ...this.snapshots,
      { id, name, createdAt: new Date().toISOString(), svg },
    ];
    this.activate(id);
    this.setDirty(true);
    await this.save();
  }

  /** Overwrite an existing snapshot's content with the live canvas, keeping
   *  its id and name; it becomes the active version. The "at capacity" path for saving new content. */
  async replaceSnapshot(id: string): Promise<void> {
    if (!this.svgEditor || this.refuseUnloaded()) return;
    const svg = this.stampCanvasBg(this.svgEditor.svgCanvas.getSvgString());
    const idx = this.snapshots.findIndex((s) => s.id === id);
    if (idx === -1) return;
    this.snapshots = this.snapshots.map((s, i) =>
      i === idx ? { ...s, svg, createdAt: new Date().toISOString() } : s,
    );
    this.activate(id);
    this.setDirty(true);
    await this.save();
  }

  /** Rename a version and its export files (links to them follow). Throws on a name versionNameError refuses. */
  async renameSnapshot(id: string, name: string): Promise<void> {
    const target = this.snapshots.find((s) => s.id === id);
    if (!target || target.name === name || this.refuseUnloaded()) return;
    const error = versionNameError(name, this.snapshots, id);
    if (error) throw new Error(error);
    this.snapshots = this.snapshots.map((s) => (s.id === id ? { ...s, name } : s));
    this.setDirty(true);
    await this.save();
    if (this.file) await renameVersionExports(this.plugin, this.file.path, { ...target, name }, target.name);
  }

  /** Delete a version and its export files. Deleting the active one leaves none active: exports go back to the
   *  plain `drawing.png`. */
  async deleteSnapshot(id: string): Promise<void> {
    const target = this.snapshots.find((s) => s.id === id);
    if (!target || this.refuseUnloaded()) return;
    this.snapshots = this.snapshots.filter((s) => s.id !== id);
    this.setDirty(true);
    await this.save();
    if (this.file) await removeVersionExports(this.plugin, this.file.path, target);
  }

  /** Load a saved snapshot's SVG into the live canvas, replacing the current
   *  drawing content, and make it the active version — non-destructive: the saved snapshots are untouched, so
   *  the user can switch back and forth freely. Flushes any in-progress edits
   *  to disk first (same "persist before switching away" pattern
   *  switchToMarkdown() uses) so restoring can't silently discard work that
   *  was never itself saved as a snapshot; that save also exports them under the version being left. */
  async restoreSnapshot(id: string): Promise<void> {
    const target = this.snapshots.find((s) => s.id === id);
    if (!target || !this.svgEditor) return;
    // Writing back would append a second block behind the cut-off one and leave the file unreadable.
    if (isTruncatedDrawing(this.currentData)) {
      new Notice("The drawing block in this file is cut off. Repair it with \"Edit as Markdown\" first.");
      return;
    }
    await this.save();
    const gen = this.loadGen;
    const { svg: raw, bg } = this.stripBookkeeping(target.svg);
    const embedded = await refreshLockedEmbeds(this.app, raw, this.file?.path ?? "");
    if (this.loadGen !== gen) return;
    const svg = namespaceSvgIds(embedded, this.file?.path ?? "");
    this.isLoading = true;
    try {
      await this.svgEditor.loadFromString(svg, { noAlert: true });
    } catch (e) {
      this.log("load-fail", { error: String(e), version: target.name });
      new Notice(`Version "${target.name}" could not be opened.`);
      return;
    } finally {
      this.isLoading = false;
    }
    this.applyCanvasBg(bg ?? "#ffffff");
    this.markLoaded();
    this.activate(id);
    this.setDirty(true);
  }
}
