/**
 * Rules for a drawing's saved versions: the manual and automatic pools, adding a
 * version (same name replaces, a full automatic pool drops its oldest), and the
 * expiry of automatic versions, the active version and the filename suffix its exports carry. Pure functions over the
 * snapshot list; the file format lives in SvgData.ts (extractSnapshots/replaceSnapshots).
 */
import { MAX_DRAWING_SNAPSHOTS, MAX_AUTO_DRAWING_SNAPSHOTS, MAX_KEPT_ORIGINALS } from "../constants";
import { genSnapshotId, type DrawingSnapshot } from "./SvgData";
import { fileNameSuffix } from "./uniqueName";

const DAY_MS = 24 * 60 * 60 * 1000;

export function isAutoSnapshot(s: DrawingSnapshot): boolean {
  return s.auto === true;
}

/** Versions the user saved by hand (the ones MAX_DRAWING_SNAPSHOTS limits). */
export function manualSnapshots(snapshots: DrawingSnapshot[]): DrawingSnapshot[] {
  return snapshots.filter((s) => !isAutoSnapshot(s) && !s.original);
}

/**
 * Keep `svg`, a drawing as its file held it before a load dropped content, as an "Original" version. The same content is
 * kept once; past MAX_KEPT_ORIGINALS the newest copy makes way, so the earliest ones stay.
 */
export function keepOriginal(snapshots: DrawingSnapshot[], svg: string): DrawingSnapshot[] {
  const originals = snapshots.filter((s) => s.original);
  if (originals.some((s) => s.svg === svg)) return snapshots;
  const dropped = originals.length >= MAX_KEPT_ORIGINALS ? originals[originals.length - 1] : undefined;
  const others = snapshots.filter((s) => s !== dropped);
  let name = "Original";
  for (let n = 2; versionNameError(name, others); n++) name = `Original ${n}`;
  return [...others, { id: genSnapshotId(), name, createdAt: new Date().toISOString(), svg, original: true }];
}

/**
 * An automatic version older than `keepDays` days. `keepDays` 0 means automatic versions never expire, and neither does
 * the active one (it is what the drawing's exports are named after).
 */
export function isExpiredSnapshot(s: DrawingSnapshot, keepDays: number, now = Date.now()): boolean {
  if (!isAutoSnapshot(s) || s.active || !(keepDays > 0)) return false;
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
 * (keeping its id and active state, taking the new kind). A manual version throws when the manual
 * pool is full; an automatic one drops the oldest automatic version instead (never the active one).
 * A name whose export filename would collide with another version's throws (see versionNameError).
 */
export function addSnapshot(
  snapshots: DrawingSnapshot[],
  name: string,
  svg: string,
  opts: { auto?: boolean; label?: string } = {},
): DrawingSnapshot[] {
  const auto = opts.auto === true;
  const existing = snapshots.find((s) => s.name === name);
  if (!existing) {
    const error = versionNameError(name, snapshots);
    if (error) throw new Error(error);
  }
  const snap: DrawingSnapshot = {
    id: existing?.id ?? genSnapshotId(),
    name,
    createdAt: new Date().toISOString(),
    svg,
    ...(auto ? { auto: true } : {}),
    ...(existing?.active ? { active: true } : {}),
  };
  const others = snapshots.filter((s) => s !== existing);
  const pool = others.filter((s) => isAutoSnapshot(s) === auto && !s.original);
  const max = auto ? MAX_AUTO_DRAWING_SNAPSHOTS : MAX_DRAWING_SNAPSHOTS;
  let kept = others;
  if (pool.length >= max) {
    if (!auto) {
      throw new Error(`${opts.label ? `"${opts.label}" ` : ""}already has ${MAX_DRAWING_SNAPSHOTS} versions; delete one first`);
    }
    const droppable = pool.filter((s) => !s.active);
    const drop = new Set(oldestFirst(droppable).slice(0, pool.length - max + 1));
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
  const error = versionNameError(name, snapshots);
  return error ? { error } : { name };
}

/** The suffix a version's exports carry: `drawing-<suffix>.png`. */
export function versionFileSuffix(name: string): string {
  return fileNameSuffix(name);
}

/**
 * Why `name` can't be a version name (ignoring the version `exceptId`, the one being renamed), or null when it can: a
 * version's exports are named after it, so two versions whose names give the same filename would overwrite each
 * other's image, and a name with nothing filename-safe in it would overwrite the drawing's own.
 */
export function versionNameError(name: string, snapshots: DrawingSnapshot[], exceptId?: string): string | null {
  const suffix = versionFileSuffix(name);
  if (!suffix) return `"${name}" has no characters a file name can use.`;
  const others = snapshots.filter((s) => s.id !== exceptId);
  if (others.some((s) => s.name === name)) return `A version named "${name}" already exists.`;
  // Case-insensitive: "-b" and "-B" are one file on macOS and Windows.
  const clash = others.find((s) => versionFileSuffix(s.name).toLowerCase() === suffix.toLowerCase());
  return clash ? `"${name}" would export to the same file as version "${clash.name}".` : null;
}

/** The version the live canvas belongs to, if any. */
export function activeSnapshot(snapshots: DrawingSnapshot[]): DrawingSnapshot | undefined {
  return snapshots.find((s) => s.active);
}

/** The list with version `id` active and no other (`null`: none active). */
export function setActiveSnapshot(snapshots: DrawingSnapshot[], id: string | null): DrawingSnapshot[] {
  return snapshots.map((s) => {
    const { active: _, ...rest } = s;
    return s.id === id ? { ...rest, active: true } : rest;
  });
}
