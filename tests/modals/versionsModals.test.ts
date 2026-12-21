import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { groupVersionsByName } from "../../src/modals/VaultVersionsModal";

vi.mock("../../src/view/SvgView", () => ({ SvgView: class {} }));
const { versionDescription } = await import("../../src/modals/VersionsModal");

const v = (path: string, name: string, auto = false, expired = false) => ({ path, name, createdAt: "", auto, expired });

describe("groupVersionsByName", () => {
  it("groups by name with drawing, automatic and expired counts, most widespread first", () => {
    const groups = groupVersionsByName([
      v("a.md", "Solo"),
      v("a.md", "Before", true, true),
      v("b.md", "Before", true),
      v("c.md", "Before"),
    ]);
    expect(groups).toEqual([
      { name: "Before", paths: ["a.md", "b.md", "c.md"], auto: 2, expired: 1 },
      { name: "Solo", paths: ["a.md"], auto: 0, expired: 0 },
    ]);
  });
});

describe("versionDescription", () => {
  // a frozen clock: `ago(2)` and the call must see the same instant, or the day count flips a day when a few ms tick over
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-06-15T12:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); });
  const ago = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
  it("tags automatic versions with their expiry", () => {
    const base = { id: "x", name: "x", svg: "" };
    expect(versionDescription({ ...base, createdAt: ago(2) }, 30)).toBe("Saved 2d ago");
    expect(versionDescription({ ...base, createdAt: ago(2), auto: true }, 30)).toBe("Saved 2d ago · automatic, expires in 28d");
    expect(versionDescription({ ...base, createdAt: ago(2), auto: true }, 0)).toBe("Saved 2d ago · automatic");
  });
  it("marks the active version, which never expires", () => {
    const base = { id: "x", name: "x", svg: "", active: true };
    expect(versionDescription({ ...base, createdAt: ago(2) }, 30)).toBe("Active · Saved 2d ago");
    expect(versionDescription({ ...base, createdAt: ago(2), auto: true }, 30)).toBe("Active · Saved 2d ago · automatic");
  });
});
