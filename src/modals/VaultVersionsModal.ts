/**
 * Vault-wide versions manager: every drawing's saved versions grouped by name,
 * with a filter, "Remove from all drawings" per name and a button that removes
 * expired automatic versions. Works through the scripting API (api.ts), so the
 * modal and scripts share one implementation.
 */
import { Modal, Notice, Setting } from "obsidian";
import type SvgPlugin from "../main";
import type { VaultVersionInfo } from "../api";

interface VersionGroup {
  name: string;
  paths: string[];
  auto: number;
  expired: number;
}

/** Group a vault-wide listing by version name, most widespread first. */
export function groupVersionsByName(versions: VaultVersionInfo[]): VersionGroup[] {
  const groups = new Map<string, VersionGroup>();
  for (const v of versions) {
    const g = groups.get(v.name) ?? { name: v.name, paths: [], auto: 0, expired: 0 };
    if (!g.paths.includes(v.path)) g.paths.push(v.path);
    if (v.auto) g.auto++;
    if (v.expired) g.expired++;
    groups.set(v.name, g);
  }
  return [...groups.values()].sort((a, b) => b.paths.length - a.paths.length || a.name.localeCompare(b.name));
}

export class VaultVersionsModal extends Modal {
  private readonly plugin: SvgPlugin;
  private versions: VaultVersionInfo[] = [];
  private filter = "";
  /** The name whose "Remove" was clicked once and now asks for confirmation. */
  private armed: string | null = null;
  private listEl!: HTMLElement;

  constructor(plugin: SvgPlugin) {
    super(plugin.app);
    this.plugin = plugin;
  }

  async onOpen(): Promise<void> {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: "Versions across the vault" });
    new Setting(contentEl).setName("Filter").addText((t) =>
      t.setPlaceholder("Version name").onChange((v) => {
        this.filter = v.trim().toLowerCase();
        this.renderList();
      }),
    );
    this.listEl = contentEl.createDiv();
    this.listEl.createEl("p", { text: "Reading drawings…" });
    await this.reload();
  }

  private async reload(): Promise<void> {
    this.versions = await this.plugin.api.listAllVersions();
    this.armed = null;
    this.renderList();
  }

  private renderList(): void {
    const el = this.listEl;
    el.empty();
    const expired = this.versions.filter((v) => v.expired).length;
    if (expired > 0) {
      new Setting(el)
        .setName("Expired automatic versions")
        .setDesc(`${expired} past the ${this.plugin.settings.autoVersionKeepDays}-day limit`)
        .addButton((b) => b.setWarning().setButtonText("Remove expired").onClick(() => void this.pruneExpired()));
    }
    const groups = groupVersionsByName(this.versions).filter((g) => g.name.toLowerCase().includes(this.filter));
    if (groups.length === 0) {
      el.createEl("p", { text: this.versions.length ? "No version matches the filter." : "No drawing has saved versions." });
      return;
    }
    for (const g of groups) {
      const parts = [`${g.paths.length} drawing${g.paths.length === 1 ? "" : "s"}`];
      if (g.auto) parts.push(`${g.auto} automatic`);
      if (g.expired) parts.push(`${g.expired} expired`);
      const row = new Setting(el).setName(g.name).setDesc(parts.join(" · "));
      row.descEl.setAttr("title", g.paths.join("\n"));
      row.addButton((b) => {
        const armed = this.armed === g.name;
        b.setWarning()
          .setButtonText(armed ? `Remove from ${g.paths.length}?` : "Remove from all")
          .onClick(() => {
            if (armed) void this.removeEverywhere(g.name);
            else { this.armed = g.name; this.renderList(); }
          });
      });
    }
  }

  private async removeEverywhere(name: string): Promise<void> {
    const changed = await this.plugin.api.deleteVersionEverywhere(name);
    new Notice(`Removed "${name}" from ${changed.length} drawing${changed.length === 1 ? "" : "s"}`);
    await this.reload();
  }

  private async pruneExpired(): Promise<void> {
    const removed = await this.plugin.api.pruneExpiredVersions();
    new Notice(`Removed ${removed} expired version${removed === 1 ? "" : "s"}`);
    await this.reload();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
