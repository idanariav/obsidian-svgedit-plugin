import { App, Modal, Notice, Setting } from "obsidian";
import type { SvgView } from "../view/SvgView";
import { chooseVersionName, nextVersionName } from "../data/versions";

/**
 * Save the live drawing as a new version named `typed` (the default name when blank). A name already in use is refused
 * with a notice instead of replacing that version. Returns whether a version was saved.
 */
export async function saveNamedVersion(view: SvgView, typed: string): Promise<boolean> {
  const chosen = chooseVersionName(typed, view.listSnapshots());
  if ("error" in chosen) {
    new Notice(chosen.error);
    return false;
  }
  try {
    await view.saveSnapshot(chosen.name);
  } catch (e) {
    new Notice(`Could not save version: ${(e as Error).message}`);
    return false;
  }
  new Notice(`Saved version "${chosen.name}"`);
  return true;
}

/** Ask for a name, then save the drawing as a new version under it ("Save drawing version as…"). */
export class SaveVersionModal extends Modal {
  private readonly view: SvgView;
  private name = "";

  constructor(app: App, view: SvgView) {
    super(app);
    this.view = view;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: "Save drawing version" });
    const placeholder = nextVersionName(this.view.listSnapshots());
    const submit = async () => {
      if (await saveNamedVersion(this.view, this.name)) this.close();
    };
    new Setting(contentEl).setName("Name").addText((text) => {
      text.setPlaceholder(placeholder).onChange((v) => { this.name = v; });
      text.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); void submit(); }
      });
      text.inputEl.focus();
    });
    new Setting(contentEl).addButton((b) => b.setButtonText("Save").setCta().onClick(() => void submit()));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
