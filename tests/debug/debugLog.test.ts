import { describe, it, expect, vi, afterEach } from "vitest";
import { DebugLog, MAX_LOG_CHARS, dropExpired, linesForFile } from "../../src/debug/debugLog";

/** Minimal in-memory stand-in for Obsidian's DataAdapter, covering only the
 *  methods DebugLog calls (exists/read/write/append/stat). */
function makeFakeAdapter() {
  const files = new Map<string, string>();
  return {
    files,
    adapter: {
      async exists(path: string) {
        return files.has(path);
      },
      async read(path: string) {
        return files.get(path) ?? "";
      },
      async write(path: string, data: string) {
        files.set(path, data);
      },
      async append(path: string, data: string) {
        files.set(path, (files.get(path) ?? "") + data);
      },
      async stat(path: string) {
        const content = files.get(path);
        return content === undefined ? null : { size: content.length, ctime: 0, mtime: 0, type: "file" as const };
      },
    },
  };
}

function makeFakeApp(adapter: ReturnType<typeof makeFakeAdapter>["adapter"]) {
  return { vault: { adapter } } as unknown as import("obsidian").App;
}

describe("DebugLog", () => {
  it("does nothing while disabled", async () => {
    const { adapter, files } = makeFakeAdapter();
    const log = new DebugLog(makeFakeApp(adapter), "debug.log", () => false);
    log.log("editor-init-start");
    await log.flush();
    expect(files.size).toBe(0);
  });

  it("buffers and flushes timestamped, JSON-detailed lines once enabled", async () => {
    const { adapter, files } = makeFakeAdapter();
    const log = new DebugLog(makeFakeApp(adapter), "debug.log", () => true);
    log.log("svg-changed", { file: "a.md", bytes: 42 });
    log.log("save-success", { ms: 5 });
    await log.flush();

    const contents = files.get("debug.log") ?? "";
    const lines = contents.trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z file \{"file":"a\.md"\}$/);
    expect(lines[1]).toMatch(/svg-changed \{"bytes":42\}$/);
    expect(lines[2]).toMatch(/save-success \{"ms":5\}$/);
  });

  it("names the drawing only when it changes", async () => {
    const { adapter, files } = makeFakeAdapter();
    const log = new DebugLog(makeFakeApp(adapter), "debug.log", () => true);
    log.log("view-load", { file: "a.md", bytes: 1 });
    log.log("save-start", { file: "a.md" });
    log.log("svgedit-warn", { message: "page-wide" });
    log.log("view-load", { file: "b.md" });
    log.log("save-start", { file: "a.md" });
    await log.flush();
    const lines = (files.get("debug.log") ?? "").trim().split("\n").map((l) => l.slice(l.indexOf(" ") + 1));
    expect(lines).toEqual([
      'file {"file":"a.md"}',
      'view-load {"bytes":1}',
      "save-start",
      'svgedit-warn {"message":"page-wide"}',
      'file {"file":"b.md"}',
      "view-load",
      'file {"file":"a.md"}',
      "save-start",
    ]);
    expect(linesForFile(files.get("debug.log") ?? "", "b.md").trim().split("\n")).toHaveLength(2);
    expect(linesForFile(files.get("debug.log") ?? "", "a.md")).not.toContain("b.md");
  });

  it("names the drawing again after clear()", async () => {
    const { adapter } = makeFakeAdapter();
    const log = new DebugLog(makeFakeApp(adapter), "debug.log", () => true);
    log.log("view-load", { file: "a.md" });
    await log.flush();
    await log.clear();
    log.log("save-start", { file: "a.md" });
    expect(await log.read()).toContain('file {"file":"a.md"}');
  });

  it("read() flushes pending lines first", async () => {
    const { adapter } = makeFakeAdapter();
    const log = new DebugLog(makeFakeApp(adapter), "debug.log", () => true);
    log.log("view-load", { bytes: 10 });
    const contents = await log.read();
    expect(contents).toContain("view-load");
  });

  it("clear() empties the log and future reads see nothing until logged again", async () => {
    const { adapter } = makeFakeAdapter();
    const log = new DebugLog(makeFakeApp(adapter), "debug.log", () => true);
    log.log("editor-init-start");
    await log.flush();
    await log.clear();
    expect(await log.read()).toBe("");
  });

  it("cuts the file back to whole lines once it passes twice the size cap", async () => {
    const { adapter, files } = makeFakeAdapter();
    const log = new DebugLog(makeFakeApp(adapter), "debug.log", () => true);
    const line = `old ${"x".repeat(995)}\n`;
    files.set("debug.log", line.repeat((MAX_LOG_CHARS * 2) / line.length + 1));
    log.log("save-success", { ms: 1 });
    await log.flush();

    const contents = files.get("debug.log") ?? "";
    expect(contents.length).toBeLessThanOrEqual(MAX_LOG_CHARS);
    expect(contents.length).toBeGreaterThan(MAX_LOG_CHARS - 2 * line.length);
    expect(contents.startsWith("old x")).toBe(true);
    expect(contents).toContain("save-success");
  });

  it("keeps the drawing's name when the size cap cuts off the line that gave it", async () => {
    const { adapter, files } = makeFakeAdapter();
    const log = new DebugLog(makeFakeApp(adapter), "debug.log", () => true);
    const line = `2026-12-22T08:00:00.000Z old ${"x".repeat(995)}\n`;
    const named = '2026-12-22T07:00:00.000Z file {"file":"a.md"}\n';
    files.set("debug.log", named + line.repeat((MAX_LOG_CHARS * 2) / line.length + 1));
    log.log("save-success", { ms: 1 });
    await log.flush();

    const contents = files.get("debug.log") ?? "";
    expect(contents.startsWith('2026-12-22T08:00:00.000Z file {"file":"a.md"}\n')).toBe(true);
    expect(linesForFile(contents, "a.md")).toBe(contents);
  });
});

describe("debug log expiry", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = Date.parse("2026-12-12T08:00:00.000Z");
  const at = (ms: number, event: string) => `${new Date(ms).toISOString()} ${event} {}\n`;
  afterEach(() => vi.useRealTimers());

  it("dropExpired keeps entries at or after the cutoff and drops a fragment without a timestamp", () => {
    const contents = 'ingrip_2","x":648}\n' + at(NOW - 8 * DAY, "old") + at(NOW - 7 * DAY, "edge") + at(NOW - DAY, "new");
    expect(dropExpired(contents, NOW - 7 * DAY)).toBe(at(NOW - 7 * DAY, "edge") + at(NOW - DAY, "new"));
  });

  it("dropExpired keeps the drawing's name when the line that gave it expires", () => {
    const contents = at(NOW - 9 * DAY, 'file {"file":"a.md"}').replace(" {}", "") + at(NOW - DAY, "new");
    expect(dropExpired(contents, NOW - 7 * DAY)).toBe(
      `${new Date(NOW - DAY).toISOString()} file {"file":"a.md"}\n` + at(NOW - DAY, "new"),
    );
  });

  it("prune() drops entries older than keepDays from the file", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { adapter, files } = makeFakeAdapter();
    files.set("debug.log", at(NOW - 10 * DAY, "old") + at(NOW - 2 * DAY, "recent"));
    const log = new DebugLog(makeFakeApp(adapter), "debug.log", () => true, () => 7);
    await log.prune();
    expect(files.get("debug.log")).toBe(at(NOW - 2 * DAY, "recent"));
  });

  it("keepDays 0 (the default) keeps every entry", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { adapter, files } = makeFakeAdapter();
    const seeded = at(NOW - 400 * DAY, "ancient");
    files.set("debug.log", seeded);
    await new DebugLog(makeFakeApp(adapter), "debug.log", () => true, () => 0).prune();
    await new DebugLog(makeFakeApp(adapter), "debug.log", () => true).prune();
    expect(files.get("debug.log")).toBe(seeded);
  });

  it("a long session drops expired entries at most once an hour", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { adapter, files } = makeFakeAdapter();
    const log = new DebugLog(makeFakeApp(adapter), "debug.log", () => true, () => 7);
    files.set("debug.log", at(NOW - 10 * DAY, "old"));
    log.log("first");
    await log.flush(); // first flush prunes
    expect(files.get("debug.log")).not.toMatch(/ old /);
    files.set("debug.log", at(NOW - 10 * DAY, "old2") + (files.get("debug.log") ?? ""));
    vi.setSystemTime(NOW + 30 * 60 * 1000);
    log.log("second");
    await log.flush(); // within the hour: left alone
    expect(files.get("debug.log")).toContain(" old2 ");
    vi.setSystemTime(NOW + 61 * 60 * 1000);
    log.log("third");
    await log.flush(); // past the hour: pruned again
    const contents = files.get("debug.log") ?? "";
    expect(contents).not.toContain(" old2 ");
    expect(contents).toMatch(/ third$/m);
  });
});
