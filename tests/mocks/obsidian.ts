/**
 * Minimal runtime stand-in for the `obsidian` package, for tests that need to
 * actually construct/drive a class extending it. The installed `obsidian`
 * package is types-only — `"main": ""`, no runtime JS at all — so
 * `class SvgView extends TextFileView` (and RestoreBackupModal extends Modal)
 * has nothing real to extend without a mock in place (see
 * tests/view/SvgView-reserved-fields.test.ts for why most SvgView coverage
 * avoids this route instead).
 *
 * Deliberately partial: only what src/view/SvgView.ts's onload/initEditor/
 * setViewData path (and its transitive imports' module-eval-time needs) touch
 * today. Expand as needed for a future test that drives more of SvgView —
 * e.g. a real save()/backup-restore flow would need `Vault`/`Notice`/IndexedDB
 * (see src/data/drawingBackup.ts) wired up too.
 */

import { vi } from "vitest";

function empty(this: HTMLElement): void {
  while (this.firstChild) this.removeChild(this.firstChild);
}

function createEl(
  this: HTMLElement,
  tag: string,
  opts?: { cls?: string | string[]; attr?: Record<string, string>; text?: string },
): HTMLElement {
  const el = document.createElement(tag);
  if (opts?.cls) el.className = Array.isArray(opts.cls) ? opts.cls.join(" ") : opts.cls;
  if (opts?.attr) for (const [k, v] of Object.entries(opts.attr)) el.setAttribute(k, v);
  if (opts?.text) el.textContent = opts.text;
  this.appendChild(el);
  return el;
}

function createDiv(
  this: HTMLElement,
  o?: string | { cls?: string | string[]; attr?: Record<string, string>; text?: string },
): HTMLElement {
  const opts = typeof o === "string" ? { cls: o } : o;
  return createEl.call(this, "div", opts);
}

function addClass(this: HTMLElement, cls: string): void {
  this.classList.add(cls);
}

function toggleClass(this: HTMLElement, cls: string, value: boolean): void {
  this.classList.toggle(cls, value);
}

/** Obsidian augments HTMLElement.prototype with these DOM convenience methods
 *  at app startup; jsdom has no idea about them, so install them once. */
function installDomExtensions(): void {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.empty ??= empty;
  proto.createEl ??= createEl;
  proto.createDiv ??= createDiv;
  proto.addClass ??= addClass;
  proto.toggleClass ??= toggleClass;
}
installDomExtensions();

export class TFile {
  path = "";
  basename = "";
}

/** Bare enough for `around(WorkspaceLeaf.prototype, ...)` (monkey-around) to
 *  patch: it just needs real own methods on the prototype to wrap. Tests
 *  construct instances and call setViewState/detach directly rather than
 *  going through a real Workspace. */
export class WorkspaceLeaf {
  id?: string;
  view: unknown;
  detach(): void {}
  async setViewState(_state: unknown, _eState?: unknown): Promise<void> {}
  recordHistory(_entry: unknown): void {}
}

export class Scope {
  register(): void {}
}

export const Platform = { isMobile: false };

export const setIcon = vi.fn();

export function normalizePath(path: string): string {
  return path;
}

export function parseYaml(_data: string): unknown {
  return {};
}

export class Modal {
  app: unknown;
  contentEl: HTMLElement = document.createElement("div");
  constructor(app: unknown) {
    this.app = app;
  }
  open(): void {}
  close(): void {}
}

export class Setting {
  constructor(_containerEl: HTMLElement) {}
  addButton(cb: (btn: unknown) => unknown): this {
    cb({ setButtonText: () => ({ setCta: () => ({ onClick: () => {} }), onClick: () => {} }) });
    return this;
  }
}

export class Notice {
  /** Every message shown so far, so a test can assert on what the user saw. */
  static shown: string[] = [];
  constructor(message: string) {
    Notice.shown.push(message);
  }
}

export abstract class SuggestModal<T> extends Modal {
  placeholder = "";
  setPlaceholder(text: string): void {
    this.placeholder = text;
  }
  abstract getSuggestions(query: string): T[];
  abstract renderSuggestion(item: T, el: HTMLElement): void;
  abstract onChooseSuggestion(item: T, evt?: unknown): void;
}

export class TextFileView {
  app: any;
  leaf: any;
  contentEl: HTMLElement;
  file: TFile | null = null;
  data = "";
  scope: unknown;
  /** What the file held when this view last read or wrote it. */
  lastSavedData: string | null = null;

  constructor(leaf: any) {
    this.leaf = leaf;
    this.app = leaf.app;
    this.contentEl = document.createElement("div");
  }

  addAction(_icon: string, _title: string, _cb: () => void): HTMLElement {
    return document.createElement("div");
  }
  register(_cb: () => void): void {}
  registerEvent(_ref: unknown): void {}
  // Real Obsidian also detaches this on unload; not needed for the tests
  // that exercise it so far — expand if one starts to depend on cleanup.
  registerDomEvent(
    el: EventTarget,
    type: string,
    callback: (evt: Event) => void,
  ): void {
    el.addEventListener(type, callback);
  }

  // The file sync of Obsidian's own TextFileView (1.16): onload() subscribes to `modify`, so a view that overrides
  // onload() without calling super never hears that its file changed.
  onload(): void {
    this.app.vault?.on?.("modify", (file: TFile) => this.onModify(file));
  }

  async onModify(file: TFile): Promise<void> {
    if (file !== this.file) return;
    const read: string = await this.app.vault.read(file);
    if (read === this.lastSavedData) return;
    this.lastSavedData = read;
    if (read === this.data) return;
    this.data = read;
    await (this as unknown as { setViewData(d: string, clear: boolean): Promise<void> }).setViewData(read, false);
  }

  async save(_clear?: boolean): Promise<void> {
    this.data = (this as unknown as { getViewData(): string }).getViewData();
    if (!this.file || !this.app.vault?.modify || this.data === this.lastSavedData) return;
    this.lastSavedData = this.data;
    await this.app.vault.modify(this.file, this.data);
  }

  async onUnloadFile(_file: TFile): Promise<void> {}
}

export class MarkdownView extends TextFileView {}

// Enough for src/main.ts (and the modules it pulls in) to load, so a test can drive SvgPlugin's methods on an
// instance it builds itself (tests/settings/externalSettingsChange.test.ts).
export class Plugin {
  app: unknown;
  manifest: unknown;
  constructor(app?: unknown, manifest?: unknown) {
    this.app = app;
    this.manifest = manifest;
  }
}
export class PluginSettingTab {
  app: unknown;
  containerEl: HTMLElement = document.createElement("div");
  constructor(app: unknown, _plugin: unknown) {
    this.app = app;
  }
}
export class AbstractInputSuggest<T> {
  constructor(_app: unknown, _inputEl: HTMLInputElement) {}
  close(): void {}
  protected _items?: T[];
}
export class FuzzySuggestModal<T> extends SuggestModal<T> {
  getSuggestions(): T[] { return []; }
  renderSuggestion(): void {}
  onChooseSuggestion(): void {}
}
export class TFolder {}
export class TAbstractFile {}
