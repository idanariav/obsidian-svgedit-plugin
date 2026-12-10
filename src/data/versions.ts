/**
 * Rules for a drawing's saved versions: the manual and automatic pools, adding a
 * version (same name replaces, a full automatic pool drops its oldest), and the
 * expiry of automatic versions. Pure functions over the snapshot list; the file
 * format lives in SvgData.ts (extractSnapshots/replaceSnapshots).
 */
import { MAX_DRAWING_SNAPSHOTS, MAX_AUTO_DRAWING_SNAPSHOTS } from "../constants";
import { genSnapshotId, type DrawingSnapshot } from "./SvgData";

const DAY_MS = 24 * 60 * 60 * 1000;

export function isAutoSnapshot(s: DrawingSnapshot): boolean {
  return s.auto === true;
}

/** Versions the user saved by hand (the ones MAX_DRAWING_SNAPSHOTS limits). */
export function manualSnapshots(snapshots: DrawingSnapshot[]): DrawingSnapshot[] {
  return snapshots.filter((s) => !isAutoSnapshot(s));
}

/** An automatic version older than `keepDays` days. `keepDays` 0 means automatic versions never expire. */
export function isExpiredSnapshot(s: DrawingSnapshot, keepDays: number, now = Date.now()): boolean {
  if (!isAutoSnapshot(s) || !(keepDays > 0)) return false;
  const created = Date.parse(s.createdAt);
  return Number.isFinite(created) && now - created > keepDays * DAY_MS;
}

export function pruneExpiredSnapshots(
  snapshots: DrawingSnapshot[],
  keepDays: number,
  now = Date.now(),
): DrawingSnapshot[] {
  return snapshots.filter((s) => !isExpiredSnapshot(s, keepDays, now));
}

/**
 * Add `svg` as version `name`. A version of the same name is replaced in place
 * (keeping its id, taking the new kind). A manual version throws when the manual
 * pool is full; an automatic one drops the oldest automatic version instead.
 */
export function addSnapshot(
  snapshots: DrawingSnapshot[],
  name: string,
  svg: string,
  opts: { auto?: boolean; label?: string } = {},
): DrawingSnapshot[] {
  const auto = opts.auto === true;
  const existing = snapshots.find((s) => s.name === name);
  const snap: DrawingSnapshot = {
    id: existing?.id ?? genSnapshotId(),
    name,
    createdAt: new Date().toISOString(),
    svg,
    ...(auto ? { auto: true } : {}),
  };
  const others = snapshots.filter((s) => s !== existing);
  const pool = others.filter((s) => isAutoSnapshot(s) === auto);
  const max = auto ? MAX_AUTO_DRAWING_SNAPSHOTS : MAX_DRAWING_SNAPSHOTS;
  let kept = others;
  if (pool.length >= max) {
    if (!auto) {
      throw new Error(`${opts.label ? `"${opts.label}" ` : ""}already has ${MAX_DRAWING_SNAPSHOTS} versions; delete one first`);
    }
    const drop = new Set(oldestFirst(pool).slice(0, pool.length - max + 1));
    kept = others.filter((s) => !drop.has(s));
  }
  if (!existing) return [...kept, snap];
  // Replace in place so the list order the user sees doesn't jump.
  return snapshots.filter((s) => s === existing || kept.includes(s)).map((s) => (s === existing ? snap : s));
}

function oldestFirst(snapshots: DrawingSnapshot[]): DrawingSnapshot[] {
  return [...snapshots].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

/** The name a new hand-saved version gets by default: "Version N" after the manual ones, never a name already in use. */
export function nextVersionName(snapshots: DrawingSnapshot[]): string {
  const taken = new Set(snapshots.map((s) => s.name));
  let n = manualSnapshots(snapshots).length + 1;
  while (taken.has(`Version ${n}`)) n++;
  return `Version ${n}`;
}

/**
 * The name to save a new version under: the one typed (trimmed), or the default when nothing was typed. A name already in
 * use is refused rather than taken, since saving under it would replace that version (`addSnapshot`).
 */
export function chooseVersionName(
  typed: string,
  snapshots: DrawingSnapshot[],
): { name: string } | { error: string } {
  const name = typed.trim() || nextVersionName(snapshots);
  if (snapshots.some((s) => s.name === name)) {
    return { error: `A version named "${name}" already exists. Pick another name, or use "Replace with current" on it.` };
  }
  return { name };
}
