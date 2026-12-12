import type { App } from "obsidian";

/** Cap on the log file's size in characters; once exceeded the oldest content
 *  is dropped so a long debug session can't grow the file unbounded. */
const MAX_LOG_CHARS = 500_000;
/** How long to batch log lines before writing, so a burst of edits (e.g.
 *  dragging a path node) doesn't turn into one disk write per event. */
const FLUSH_DELAY_MS = 500;
/** How often a long logging session drops expired entries (it also happens on
 *  load), so the whole file isn't re-read on every flush. */
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The entries of `contents` logged at or after `cutoff` (ms since epoch). A
 *  line without a leading timestamp, such as the fragment the size cap leaves
 *  at the top, goes too. */
export function dropExpired(contents: string, cutoff: number): string {
  return contents
    .split("\n")
    .filter((line) => {
      const time = Date.parse(line.slice(0, line.indexOf(" ")));
      return Number.isFinite(time) && time >= cutoff;
    })
    .map((line) => line + "\n")
    .join("");
}

/** Append-only action log for diagnosing hard-to-reproduce editor bugs (e.g. a
 *  path node edit that doesn't persist). Only active while the "Debug
 *  logging" setting is on — each call re-checks the live setting via
 *  `isEnabled`, so toggling it takes effect immediately for every open view
 *  without needing to push state to them. Writes land in the plugin's own
 *  config dir (not the vault), so the log never shows up in search/graph view
 *  and isn't synced. */
export class DebugLog {
  private buffer: string[] = [];
  private flushTimer: number | null = null;
  private flushing: Promise<void> = Promise.resolve();
  private lastPrune = 0;

  /** @param keepDays entries older than this many days are dropped; 0 keeps
   *  them (the size cap still applies) */
  constructor(
    private readonly app: App,
    private readonly logPath: string,
    private readonly isEnabled: () => boolean,
    private readonly keepDays: () => number = () => 0,
  ) {}

  log(event: string, detail?: Record<string, unknown>): void {
    if (!this.isEnabled()) return;
    const line = `${new Date().toISOString()} ${event}${detail ? " " + JSON.stringify(detail) : ""}\n`;
    this.buffer.push(line);
    if (this.flushTimer === null) {
      this.flushTimer = window.setTimeout(() => {
        this.flushTimer = null;
        void this.flush();
      }, FLUSH_DELAY_MS);
    }
  }

  /** Write any buffered lines now (e.g. before the plugin unloads). Best-effort. */
  async flush(): Promise<void> {
    if (this.buffer.length === 0) return;
    const lines = this.buffer.join("");
    this.buffer = [];
    this.flushing = this.flushing.then(() => this.append(lines)).catch(() => {});
    await this.flushing;
  }

  private async append(lines: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    try {
      if (await adapter.exists(this.logPath)) {
        await adapter.append(this.logPath, lines);
      } else {
        await adapter.write(this.logPath, lines);
      }
      const stat = await adapter.stat(this.logPath);
      if (stat && stat.size > MAX_LOG_CHARS * 2) {
        const existing = await adapter.read(this.logPath);
        await adapter.write(this.logPath, existing.slice(-MAX_LOG_CHARS));
      }
      if (Date.now() - this.lastPrune >= PRUNE_INTERVAL_MS) await this.dropExpiredNow();
    } catch { /* best-effort */ }
  }

  /** Drop the entries older than the `keepDays` setting (e.g. on load). Best-effort. */
  async prune(): Promise<void> {
    this.flushing = this.flushing.then(() => this.dropExpiredNow()).catch(() => {});
    await this.flushing;
  }

  private async dropExpiredNow(): Promise<void> {
    this.lastPrune = Date.now();
    const days = this.keepDays();
    if (!(days > 0)) return;
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(this.logPath))) return;
    const existing = await adapter.read(this.logPath);
    const kept = dropExpired(existing, Date.now() - days * DAY_MS);
    if (kept.length !== existing.length) await adapter.write(this.logPath, kept);
  }

  /** Current log contents, or "" if none/on error. Used by the "Copy debug
   *  log" settings button. */
  async read(): Promise<string> {
    await this.flush();
    try {
      const adapter = this.app.vault.adapter;
      return (await adapter.exists(this.logPath)) ? await adapter.read(this.logPath) : "";
    } catch {
      return "";
    }
  }

  /** Empty the log file. Used by the "Clear debug log" settings button. */
  async clear(): Promise<void> {
    this.buffer = [];
    try {
      await this.app.vault.adapter.write(this.logPath, "");
    } catch { /* best-effort */ }
  }
}
