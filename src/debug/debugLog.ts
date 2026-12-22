import type { App } from "obsidian";

/** Size in characters the log file is cut back to once it passes twice this, so
 *  a long debug session can't grow it unbounded. Heavy drawing writes about 2MB
 *  an hour, so this holds several hours of work: a bug can be reported after
 *  moving on to other drawings. */
export const MAX_LOG_CHARS = 10_000_000;
/** How long to batch log lines before writing, so a burst of edits (e.g.
 *  dragging a path node) doesn't turn into one disk write per event. */
const FLUSH_DELAY_MS = 500;
/** How often a long logging session drops expired entries (it also happens on
 *  load), so the whole file isn't re-read on every flush. */
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// A drawing is named once, on a `file` line, when the lines that follow start
// being about it: repeating the path on every line was a seventh of the log.
const FILE_LINE = /^\S+ file (\{.*\})$/;

/** The drawing a `file` line names, or null for any other line. */
function fileNamedBy(line: string): string | null {
  const json = FILE_LINE.exec(line)?.[1];
  if (!json) return null;
  try {
    return (JSON.parse(json) as { file: string }).file;
  } catch {
    return null;
  }
}

const fileLine = (time: string, file: string): string => `${time} file ${JSON.stringify({ file })}\n`;

/** `kept`, the end of a log whose start `dropped` was cut off, with the name of
 *  the drawing its first lines are about put back on top. */
function keepFileName(dropped: string, kept: string): string {
  if (!kept || fileNamedBy(kept.slice(0, kept.indexOf("\n"))) !== null) return kept;
  let file: string | null = null;
  for (const line of dropped.split("\n")) file = fileNamedBy(line) ?? file;
  return file === null ? kept : fileLine(kept.slice(0, kept.indexOf(" ")), file) + kept;
}

/** The lines of `contents` that are about the drawing at `file`. */
export function linesForFile(contents: string, file: string): string {
  let current: string | null = null;
  return contents
    .split("\n")
    .filter((line) => {
      current = fileNamedBy(line) ?? current;
      return line !== "" && current === file;
    })
    .map((line) => line + "\n")
    .join("");
}

/** The entries of `contents` logged at or after `cutoff` (ms since epoch). A
 *  line without a leading timestamp, such as the fragment the size cap leaves
 *  at the top, goes too. */
export function dropExpired(contents: string, cutoff: number): string {
  let dropped = "";
  let kept = "";
  for (const line of contents.split("\n")) {
    const time = Date.parse(line.slice(0, line.indexOf(" ")));
    if (Number.isFinite(time) && time >= cutoff) kept += line + "\n";
    else dropped += line + "\n";
  }
  return keepFileName(dropped, kept);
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
  /** The drawing the latest lines are about (the last `file` line written). */
  private file: string | null = null;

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
    const time = new Date().toISOString();
    const { file, ...rest } = detail ?? {};
    if (typeof file === "string" && file !== this.file) {
      this.file = file;
      this.buffer.push(fileLine(time, file));
    }
    const json = Object.keys(rest).length ? " " + JSON.stringify(rest) : "";
    this.buffer.push(`${time} ${event}${json}\n`);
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
        const tail = existing.slice(-MAX_LOG_CHARS);
        // start at a whole line, not partway through the oldest kept one
        const kept = tail.slice(tail.indexOf("\n") + 1);
        await adapter.write(this.logPath, keepFileName(existing.slice(0, existing.length - kept.length), kept));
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
    this.file = null;
    try {
      await this.app.vault.adapter.write(this.logPath, "");
    } catch { /* best-effort */ }
  }
}
