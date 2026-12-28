import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type SvgPlugin from "../main";
import type { ExportFolderMapping, UiMode } from "./defaults";
import { FolderSuggest } from "./FolderSuggest";
import { FileSuggest } from "./FileSuggest";

/** "inherit" maps to undefined; "true"/"false" map to the matching boolean. */
type TriState = "inherit" | "true" | "false";

function toTriState(value: boolean | undefined): TriState {
  if (value === undefined) return "inherit";
  return value ? "true" : "false";
}

function fromTriState(value: TriState): boolean | undefined {
  if (value === "inherit") return undefined;
  return value === "true";
}

export class SvgSettingsTab extends PluginSettingTab {
  plugin: SvgPlugin;

  constructor(app: App, plugin: SvgPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    // ── Open mode ────────────────────────────────────────────────────────────
    new Setting(containerEl).setHeading().setName("Open mode");

    new Setting(containerEl)
      .setName("Open as Markdown by default")
      .setDesc(
        "When no per-file or per-folder override exists, open drawings in Markdown view instead of the SVG editor.",
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.openAsMarkdown)
          .onChange(async (v) => {
            this.plugin.settings.openAsMarkdown = v;
            await this.plugin.saveSettings();
          }),
      );

    // ── Appearance ───────────────────────────────────────────────────────────
    new Setting(containerEl).setHeading().setName("Appearance");

    new Setting(containerEl)
      .setName("Editor theme")
      .setDesc(
        "Theme for the SVG editor. \"Match Obsidian\" (default) follows Obsidian's light/dark mode.",
      )
      .addDropdown((d) =>
        d
          .addOptions({
            auto: "Match Obsidian",
            light: "Light",
            dark: "Dark",
          })
          .setValue(this.plugin.settings.editorTheme)
          .onChange(async (v) => {
            this.plugin.settings.editorTheme = v as "auto" | "light" | "dark";
            await this.plugin.saveSettings();
            this.plugin.refreshOpenEditorThemes();
          }),
      );

    new Setting(containerEl)
      .setName("Editor UI mode (desktop)")
      .setDesc(
        "Layout used when Obsidian runs on a computer. \"Tablet\" enables svgedit's "
        + "touch-first shell; \"Mobile\" opens drawings view-only, with Pencil and Text after tapping Edit; "
        + "\"Desktop\" uses the standard layout. Takes effect on the next drawing opened.",
      )
      .addDropdown((d) =>
        d
          .addOptions({
            desktop: "Desktop",
            tablet: "Tablet",
            mobile: "Mobile (view first)",
          })
          .setValue(this.plugin.settings.uiModeDesktop)
          .onChange(async (v) => {
            this.plugin.settings.uiModeDesktop = v as UiMode;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Editor UI mode (mobile)")
      .setDesc(
        "Layout used when Obsidian runs on a phone or tablet. \"Mobile\" suits phones: drawings open "
        + "view-only (pan and zoom), and Edit gives Pencil and Text. Takes effect on the next drawing opened.",
      )
      .addDropdown((d) =>
        d
          .addOptions({
            desktop: "Desktop",
            tablet: "Tablet",
            mobile: "Mobile (view first)",
          })
          .setValue(this.plugin.settings.uiModeMobile)
          .onChange(async (v) => {
            this.plugin.settings.uiModeMobile = v as UiMode;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Smart snapping")
      .setDesc(
        "Start with smart snapping (alignment and spacing guides) on. It can still be "
        + "toggled from the editor's View menu. Takes effect on the next drawing opened.",
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.smartSnapping)
          .onChange(async (v) => {
            this.plugin.settings.smartSnapping = v;
            await this.plugin.saveSettings();
          }),
      );

    // ── Storage ──────────────────────────────────────────────────────────────
    new Setting(containerEl).setHeading().setName("Storage");

    new Setting(containerEl)
      .setName("Compress drawing data")
      .setDesc(
        "Store the drawing compressed inside the note to keep files slim. "
        + "Turn off for readable, plain-text SVG (better git diffs and search). "
        + "Existing drawings migrate to the chosen format the next time they're saved.",
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.compressDrawingData)
          .onChange(async (v) => {
            this.plugin.settings.compressDrawingData = v;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Autosave interval (seconds)")
      .setDesc(
        "How many seconds after you stop drawing an open drawing with unsaved edits "
        + "is written to its note. Switching away, toggling view and closing always "
        + "save and re-export the companion image immediately — this just bounds how "
        + "much in-progress work a crash could lose. Set to 0 to disable the timer.",
      )
      .addText((t) =>
        t
          .setPlaceholder("15")
          .setValue(String(this.plugin.settings.autosaveSeconds))
          .onChange(async (v) => {
            const n = Number(v);
            if (!Number.isFinite(n) || n < 0) return;
            this.plugin.settings.autosaveSeconds = Math.floor(n);
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Fonts folder")
      .setDesc(
        "Vault folder where custom fonts you add in the editor are stored as "
        + ".woff2 files. As normal vault files they sync across devices. Created "
        + "automatically when you first add a font.",
      )
      .addText((t) => {
        new FolderSuggest(this.app, t.inputEl, async (v) => {
          this.plugin.settings.fontsFolder = v.trim() || "svgedit-fonts";
          await this.plugin.saveSettings();
        });
        t
          .setPlaceholder("svgedit-fonts")
          .setValue(this.plugin.settings.fontsFolder)
          .onChange(async (v) => {
            this.plugin.settings.fontsFolder = v.trim() || "svgedit-fonts";
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Layout folders")
      .setDesc(
        "Drawings in these folders (one per line, subfolders included) are the "
        + "canvas layouts offered in the editor's Canvas settings, grouped by folder. "
        + "Renaming, editing or deleting one updates the list. \"Save current\" "
        + "creates a new drawing in the first folder.",
      )
      .addTextArea((t) => {
        t.inputEl.rows = 3;
        t
          .setPlaceholder("Sketch Editor Layouts")
          .setValue(this.plugin.settings.layoutFolders.join("\n"))
          .onChange(async (v) => {
            this.plugin.settings.layoutFolders = v.split("\n").map((f) => f.trim()).filter(Boolean);
            await this.plugin.saveSettings();
            await this.plugin.layoutLibrary.rebuild();
          });
      });

    // ── Auto-export ──────────────────────────────────────────────────────────
    new Setting(containerEl).setHeading().setName("Auto-export");

    new Setting(containerEl)
      .setName("Export SVG on save")
      .setDesc("Write a companion .svg file next to the drawing on every save.")
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.autoExportSvg)
          .onChange(async (v) => {
            this.plugin.settings.autoExportSvg = v;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Export PNG on save")
      .setDesc("Write a companion .png file next to the drawing on every save.")
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.autoExportPng)
          .onChange(async (v) => {
            this.plugin.settings.autoExportPng = v;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Transparent PNG background")
      .setDesc(
        "Export PNGs with a transparent background. When off, a white fill is painted behind the drawing.",
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.transparentBackground)
          .onChange(async (v) => {
            this.plugin.settings.transparentBackground = v;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Export region (frame name)")
      .setDesc(
        "Leave blank to export the whole canvas. Enter a frame name to crop exports to the matching frame. "
        + "If no frame matches, the whole canvas is exported. Frame rects are always stripped from exports.",
      )
      .addText((t) =>
        t
          .setPlaceholder("Whole canvas")
          .setValue(this.plugin.settings.exportFrame)
          .onChange(async (v) => {
            this.plugin.settings.exportFrame = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("PNG scale")
      .setDesc("Pixel density multiplier for exported PNGs (1 = 1:1, 2 = 2×).")
      .addDropdown((d) =>
        d
          .addOptions({ "0.5": "0.5×", "1": "1×", "2": "2×", "4": "4×" })
          .setValue(String(this.plugin.settings.pngScale))
          .onChange(async (v) => {
            this.plugin.settings.pngScale = parseFloat(v);
            await this.plugin.saveSettings();
          }),
      );

    // ── Versions ─────────────────────────────────────────────────────────────
    new Setting(containerEl).setHeading().setName("Versions");

    new Setting(containerEl)
      .setName("Automatic versions expire after (days)")
      .setDesc(
        "Versions saved automatically by scripts are removed after this many days, the next time the drawing's versions are written or through \"Remove expired automatic versions\". 0 keeps them until the automatic pool is full. Versions you save yourself never expire.",
      )
      .addText((t) =>
        t
          .setValue(String(this.plugin.settings.autoVersionKeepDays))
          .onChange(async (v) => {
            const days = Number(v);
            if (!Number.isFinite(days) || days < 0) return;
            this.plugin.settings.autoVersionKeepDays = Math.floor(days);
            await this.plugin.saveSettings();
          }),
      );

    // ── File sync ────────────────────────────────────────────────────────────
    new Setting(containerEl).setHeading().setName("File sync");

    new Setting(containerEl)
      .setName("Keep companion files in sync")
      .setDesc(
        "When a drawing is renamed or deleted, automatically rename/delete its companion .svg and .png files.",
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.keepInSync)
          .onChange(async (v) => {
            this.plugin.settings.keepInSync = v;
            await this.plugin.saveSettings();
          }),
      );

    // ── Excalidraw import ─────────────────────────────────────────────────────
    // ── Conversion ────────────────────────────────────────────────────────────
    new Setting(containerEl).setHeading().setName("Conversion");

    new Setting(containerEl)
      .setName("Add tag on conversion")
      .setDesc(
        "When converting a note into an SVG drawing, add a frontmatter tag to "
        + "mark it.",
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.addDrawingTag)
          .onChange(async (v) => {
            this.plugin.settings.addDrawingTag = v;
            await this.plugin.saveSettings();
            this.display();
          }),
      );

    if (this.plugin.settings.addDrawingTag) {
      new Setting(containerEl)
        .setName("Tag text")
        .setDesc("The tag added to converted drawings (without a leading #).")
        .addText((t) =>
          t
            .setPlaceholder("svg")
            .setValue(this.plugin.settings.drawingTag)
            .onChange(async (v) => {
              this.plugin.settings.drawingTag = v;
              await this.plugin.saveSettings();
            }),
        );
    }

    new Setting(containerEl).setHeading().setName("Excalidraw import");

    new Setting(containerEl)
      .setName("Remove Excalidraw data after converting")
      .setDesc(
        "When converting an Excalidraw drawing to SVG, delete the original "
        + "\"# Excalidraw Data\" section from the note. Off keeps it as inert text.",
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.removeExcalidrawData)
          .onChange(async (v) => {
            this.plugin.settings.removeExcalidrawData = v;
            await this.plugin.saveSettings();
          }),
      );

    // ── Canvas defaults ───────────────────────────────────────────────────────
    new Setting(containerEl).setHeading().setName("New drawing defaults");

    new Setting(containerEl)
      .setName("Canvas width")
      .addText((t) =>
        t
          .setValue(String(this.plugin.settings.defaultCanvasWidth))
          .onChange(async (v) => {
            const n = parseInt(v);
            if (!isNaN(n) && n > 0) {
              this.plugin.settings.defaultCanvasWidth = n;
              await this.plugin.saveSettings();
            }
          }),
      );

    new Setting(containerEl)
      .setName("Canvas height")
      .addText((t) =>
        t
          .setValue(String(this.plugin.settings.defaultCanvasHeight))
          .onChange(async (v) => {
            const n = parseInt(v);
            if (!isNaN(n) && n > 0) {
              this.plugin.settings.defaultCanvasHeight = n;
              await this.plugin.saveSettings();
            }
          }),
      );

    new Setting(containerEl)
      .setName("Drawings folder")
      .setDesc(
        "Default vault folder for new drawings (e.g. Drawings). Leave blank for vault root.",
      )
      .addText((t) => {
        new FolderSuggest(this.app, t.inputEl, async (v) => {
          this.plugin.settings.drawingsFolder = v.trim();
          await this.plugin.saveSettings();
        });
        t
          .setPlaceholder("Drawings")
          .setValue(this.plugin.settings.drawingsFolder)
          .onChange(async (v) => {
            this.plugin.settings.drawingsFolder = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Templates folder")
      .setDesc(
        "Limits the \"Default template\" and \"Default drawing template\" "
        + "suggestions below to this folder (including its subfolders). Leave "
        + "blank to search the whole vault.",
      )
      .addText((t) => {
        new FolderSuggest(this.app, t.inputEl, async (v) => {
          this.plugin.settings.templatesFolder = v.trim();
          await this.plugin.saveSettings();
        });
        t
          .setPlaceholder("Templates")
          .setValue(this.plugin.settings.templatesFolder)
          .onChange(async (v) => {
            this.plugin.settings.templatesFolder = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Template for new drawings")
      .setDesc(
        "New drawings (\"New drawing\", \"New drawing for current note\") start "
        + "from this file. If Templater is installed, they're created by running "
        + "this file through Templater itself, so its script/frontmatter render "
        + "normally — e.g. a script that dynamically embeds a separate drawing "
        + "file works here. Otherwise they inherit its static frontmatter fields "
        + "without overwriting fields the note already has. Not used by \"Convert "
        + "note to SVG drawing\" — see \"Default drawing template\" below. Leave "
        + "blank for a blank canvas.",
      )
      .addText((t) => {
        new FileSuggest(
          this.app,
          t.inputEl,
          async (v) => {
            this.plugin.settings.defaultTemplate = v.trim();
            await this.plugin.saveSettings();
          },
          () => this.plugin.settings.templatesFolder,
        );
        t
          .setPlaceholder("Templates/Drawing.md")
          .setValue(this.plugin.settings.defaultTemplate)
          .onChange(async (v) => {
            this.plugin.settings.defaultTemplate = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Starting drawing for converted notes")
      .setDesc(
        "\"Convert note to drawing\" starts from this drawing's content. "
        + "Read directly, without running Templater, so point this at a drawing "
        + "with literal Sketch Editor Data rather than at a Templater script — "
        + "if \"Default template\" above uses Templater to dynamically embed a "
        + "drawing, use that embedded drawing file here instead. Leave blank for "
        + "a blank canvas.",
      )
      .addText((t) => {
        new FileSuggest(
          this.app,
          t.inputEl,
          async (v) => {
            this.plugin.settings.defaultDrawingTemplate = v.trim();
            await this.plugin.saveSettings();
          },
          () => this.plugin.settings.templatesFolder,
        );
        t
          .setPlaceholder("Templates/Drawing.md")
          .setValue(this.plugin.settings.defaultDrawingTemplate)
          .onChange(async (v) => {
            this.plugin.settings.defaultDrawingTemplate = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("New drawing filename suffix")
      .setDesc(
        "Appended to the note's name by \"New drawing for this file\" (e.g. \"claim x\" "
        + "→ \"claim x (drawing)\"). Filename clashes get a number before the suffix (\"claim x 1 (drawing)\"). Leave blank "
        + "to use the note's name as-is.",
      )
      .addText((t) =>
        t
          .setPlaceholder(" (drawing)")
          .setValue(this.plugin.settings.newDrawingSuffix)
          .onChange(async (v) => {
            this.plugin.settings.newDrawingSuffix = v;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Link back field")
      .setDesc(
        "Frontmatter field added by \"New drawing for this file\", containing a link "
        + "back to the note the drawing was created for. Leave blank to skip linking.",
      )
      .addText((t) =>
        t
          .setPlaceholder("Resources")
          .setValue(this.plugin.settings.newDrawingLinkField)
          .onChange(async (v) => {
            this.plugin.settings.newDrawingLinkField = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Note drawings field")
      .setDesc(
        "Frontmatter field added to the note by \"New drawing for this file\", "
        + "containing a list of links to its drawings (a note can have more than one). "
        + "Leave blank to skip linking.",
      )
      .addText((t) =>
        t
          .setPlaceholder("Drawings")
          .setValue(this.plugin.settings.noteDrawingsField)
          .onChange(async (v) => {
            this.plugin.settings.noteDrawingsField = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    // ── Folder overrides ─────────────────────────────────────────────────────
    new Setting(containerEl).setHeading().setName("Folder overrides");

    containerEl.createEl("p", {
      text: "Per-folder settings override the global defaults above. "
        + "Use \"Inherit\" to fall back to the global value. "
        + "Individual file frontmatter (svg-open-md, svg-auto-export, svg-transparent-bg, svg-export-frame) takes highest priority.",
      cls: "setting-item-description",
    });

    // "Add folder" button
    new Setting(containerEl)
      .addButton((btn) =>
        btn
          .setButtonText("+ Add folder")
          .setCta()
          .onClick(async () => {
            this.plugin.settings.folderConfigs.push({ folder: "" });
            await this.plugin.saveSettings();
            this.display(); // re-render
          }),
      );

    // Render one block per folder config
    for (let i = 0; i < this.plugin.settings.folderConfigs.length; i++) {
      this.renderFolderBlock(containerEl, i);
    }

    // ── Export folder mappings ────────────────────────────────────────────────
    new Setting(containerEl).setHeading().setName("Export folder mappings");

    containerEl.createEl("p", {
      text: "Map drawings in a source folder to a different export folder for their companion .svg and .png files. "
        + "Turn on \"Mirror subfolders\" to map a parent folder once and keep its folder structure. "
        + "Longest-prefix match wins. If no mapping matches, companions are exported next to the drawing.",
      cls: "setting-item-description",
    });

    new Setting(containerEl)
      .addButton((btn) =>
        btn
          .setButtonText("+ Add mapping")
          .setCta()
          .onClick(async () => {
            this.plugin.settings.exportFolderMappings.push({ sourceFolder: "", exportFolder: "" });
            await this.plugin.saveSettings();
            this.display();
          }),
      );

    for (let i = 0; i < this.plugin.settings.exportFolderMappings.length; i++) {
      this.renderMappingRow(containerEl, i);
    }

    // ── Debug ────────────────────────────────────────────────────────────────
    new Setting(containerEl).setHeading().setName("Debug");

    new Setting(containerEl)
      .setName("Debug logging")
      .setDesc(
        "Log editor actions (load, edit, save, export) with timestamps to a local "
        + "file, to help capture what led up to a hard-to-reproduce bug. Also logs "
        + "editor state that's flagged as desynced — a selection box, path-node "
        + "grip, or group dimming still rendered but no longer backed by the "
        + "model. Off by default; the log lives outside the vault, in this "
        + "plugin's own folder, and is never synced.",
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.debugLogging)
          .onChange(async (v) => {
            this.plugin.settings.debugLogging = v;
            await this.plugin.saveSettings();
            this.plugin.refreshOpenEditorDebugLogger();
          }),
      );

    new Setting(containerEl)
      .setName("Keep debug log entries for (days)")
      .setDesc(
        "Entries older than this are removed from the log when the plugin loads and every hour while logging, so a log left on stays short. 0 keeps them (the log is still capped in size).",
      )
      .addText((t) =>
        t
          .setValue(String(this.plugin.settings.debugLogKeepDays))
          .onChange(async (v) => {
            const days = Number(v);
            if (!Number.isFinite(days) || days < 0) return;
            this.plugin.settings.debugLogKeepDays = Math.floor(days);
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Debug log")
      .setDesc(
        "Copy the collected log (all of it, or only the open drawing's lines) so "
        + "it can be attached to a bug report, or clear it to start fresh before "
        + "reproducing an issue.",
      )
      .addButton((btn) =>
        btn
          .setButtonText("Copy this drawing's")
          .onClick(() => void this.plugin.copyDrawingDebugLog()),
      )
      .addButton((btn) =>
        btn
          .setButtonText("Copy to clipboard")
          .onClick(async () => {
            const contents = await this.plugin.debugLog.read();
            await navigator.clipboard.writeText(contents || "(empty)");
            new Notice(contents ? "Debug log copied to clipboard." : "Debug log is empty.");
          }),
      )
      .addButton((btn) =>
        btn
          .setButtonText("Clear")
          .onClick(async () => {
            await this.plugin.debugLog.clear();
            new Notice("Debug log cleared.");
          }),
      );
  }

  private renderMappingRow(containerEl: HTMLElement, index: number): void {
    const mapping: ExportFolderMapping = this.plugin.settings.exportFolderMappings[index];

    const wrapper = containerEl.createDiv("svg-plugin-mapping-row");
    wrapper.style.cssText =
      "border: 1px solid var(--background-modifier-border); " +
      "border-radius: 6px; padding: 8px 12px; margin-bottom: 12px;";

    new Setting(wrapper)
      .setName("Source folder")
      .setDesc("Drawings in this vault folder (and sub-folders) use the custom export path.")
      .addText((t) => {
        new FolderSuggest(this.app, t.inputEl, async (v) => {
          this.plugin.settings.exportFolderMappings[index].sourceFolder = v.trim();
          await this.plugin.saveSettings();
        });
        t
          .setPlaceholder("Content/Concepts")
          .setValue(mapping.sourceFolder)
          .onChange(async (v) => {
            this.plugin.settings.exportFolderMappings[index].sourceFolder = v.trim();
            await this.plugin.saveSettings();
          });
      })
      .addButton((btn) =>
        btn
          .setIcon("trash")
          .setTooltip("Remove this mapping")
          .onClick(async () => {
            this.plugin.settings.exportFolderMappings.splice(index, 1);
            await this.plugin.saveSettings();
            this.display();
          }),
      );

    new Setting(wrapper)
      .setName("Export folder")
      .setDesc("Companion files are written here instead of next to the drawing.")
      .addText((t) => {
        new FolderSuggest(this.app, t.inputEl, async (v) => {
          this.plugin.settings.exportFolderMappings[index].exportFolder = v.trim();
          await this.plugin.saveSettings();
        });
        t
          .setPlaceholder("Assets/Concepts")
          .setValue(mapping.exportFolder)
          .onChange(async (v) => {
            this.plugin.settings.exportFolderMappings[index].exportFolder = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(wrapper)
      .setName("Mirror subfolders")
      .setDesc("Keep sub-folder names: with Content → Visuals, a drawing in Content/Notes exports to Visuals/Notes.")
      .addToggle((t) =>
        t
          .setValue(mapping.mirrorSubfolders ?? false)
          .onChange(async (v) => {
            this.plugin.settings.exportFolderMappings[index].mirrorSubfolders = v;
            await this.plugin.saveSettings();
          }),
      );
  }

  private renderFolderBlock(containerEl: HTMLElement, index: number): void {
    const cfg = this.plugin.settings.folderConfigs[index];

    const wrapper = containerEl.createDiv("svg-plugin-folder-block");
    wrapper.style.cssText =
      "border: 1px solid var(--background-modifier-border); " +
      "border-radius: 6px; padding: 8px 12px; margin-bottom: 12px;";

    // Folder path + remove button
    new Setting(wrapper)
      .setName("Folder path")
      .setDesc("Vault-relative path, e.g. Drawings/work")
      .addText((t) => {
        new FolderSuggest(this.app, t.inputEl, async (v) => {
          this.plugin.settings.folderConfigs[index].folder = v.trim();
          await this.plugin.saveSettings();
        });
        t
          .setPlaceholder("Folder/Path")
          .setValue(cfg.folder)
          .onChange(async (v) => {
            this.plugin.settings.folderConfigs[index].folder = v.trim();
            await this.plugin.saveSettings();
          });
      })
      .addButton((btn) =>
        btn
          .setIcon("trash")
          .setTooltip("Remove this folder override")
          .onClick(async () => {
            this.plugin.settings.folderConfigs.splice(index, 1);
            await this.plugin.saveSettings();
            this.display();
          }),
      );

    // Open as
    new Setting(wrapper)
      .setName("Open as")
      .setDesc("How to open drawings in this folder by default.")
      .addDropdown((d) =>
        d
          .addOptions({
            inherit: "Inherit (global default)",
            "false": "SVG editor",
            "true": "Markdown view",
          })
          .setValue(toTriState(cfg.openAsMarkdown))
          .onChange(async (v) => {
            this.plugin.settings.folderConfigs[index].openAsMarkdown = fromTriState(v as TriState);
            await this.plugin.saveSettings();
          }),
      );

    // Auto-export SVG
    new Setting(wrapper)
      .setName("Auto-export SVG")
      .setDesc("Whether to write a companion .svg file on save.")
      .addDropdown((d) =>
        d
          .addOptions({
            inherit: "Inherit (global default)",
            "true": "Yes",
            "false": "No",
          })
          .setValue(toTriState(cfg.autoExportSvg))
          .onChange(async (v) => {
            this.plugin.settings.folderConfigs[index].autoExportSvg = fromTriState(v as TriState);
            await this.plugin.saveSettings();
          }),
      );

    // Auto-export PNG
    new Setting(wrapper)
      .setName("Auto-export PNG")
      .setDesc("Whether to write a companion .png file on save.")
      .addDropdown((d) =>
        d
          .addOptions({
            inherit: "Inherit (global default)",
            "true": "Yes",
            "false": "No",
          })
          .setValue(toTriState(cfg.autoExportPng))
          .onChange(async (v) => {
            this.plugin.settings.folderConfigs[index].autoExportPng = fromTriState(v as TriState);
            await this.plugin.saveSettings();
          }),
      );

    // Transparent background
    new Setting(wrapper)
      .setName("Transparent PNG background")
      .setDesc("Whether exported PNGs use a transparent background.")
      .addDropdown((d) =>
        d
          .addOptions({
            inherit: "Inherit (global default)",
            "true": "Yes — transparent",
            "false": "No — white fill",
          })
          .setValue(toTriState(cfg.transparentBackground))
          .onChange(async (v) => {
            this.plugin.settings.folderConfigs[index].transparentBackground = fromTriState(v as TriState);
            await this.plugin.saveSettings();
          }),
      );

    // Export region (frame name)
    new Setting(wrapper)
      .setName("Export region (frame name)")
      .setDesc("Blank inherits the global value. Enter a frame name to crop exports to it for drawings in this folder.")
      .addText((t) =>
        t
          .setPlaceholder("Inherit")
          .setValue(cfg.exportFrame ?? "")
          .onChange(async (v) => {
            const trimmed = v.trim();
            this.plugin.settings.folderConfigs[index].exportFrame = trimmed === "" ? undefined : trimmed;
            await this.plugin.saveSettings();
          }),
      );
  }
}
