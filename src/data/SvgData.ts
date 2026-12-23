import LZString from "lz-string";
import {
  SVGEDIT_SECTION_OPEN,
  DRAWING_SECTION_HEADING,
  DRAWING_FENCE_OPEN,
  DRAWING_FENCE_COMPRESSED_OPEN,
  DRAWING_FENCE_CLOSE,
  DRAWING_SECTION_END,
  EMPTY_SVG,
  FRONTMATTER_KEY_PLUGIN,
  FRONTMATTER_PLUGIN_VALUE,
  SWITCH_NOTICE,
  LINKED_FILES_HEADING,
  VAULT_LINK_ATTR,
  CANVAS_BG_ATTR,
  PLUGIN_VERSION_ATTR,
  SNAPSHOTS_SECTION_HEADING,
  SNAPSHOTS_FENCE_OPEN,
  SNAPSHOTS_FENCE_COMPRESSED_OPEN,
  SNAPSHOTS_FENCE_CLOSE,
} from "../constants";

// Matches the fenced raw-SVG block between the ## Drawing heading and the %%
// terminator, capturing the SVG content inside the fence. The optional
// section-heading wrapper may sit just above; this regex only needs the inner
// block.
const RAW_BLOCK_REGEX =
  /## Drawing\n```svg\n([\s\S]*?)\n```\s*\n%%/;

// Matches the fenced compressed-SVG block, capturing the chunked base64 payload.
const COMPRESSED_BLOCK_REGEX =
  /## Drawing\n```compressed-svg\n([\s\S]*?)\n```\s*\n%%/;

// One `%%` + section-heading wrapper opening. Accepts the current "Sketch Editor
// Data" heading and the legacy "SVGEdit Data" name, and tolerates blank lines
// after the `%%` fence (an older format left a `%%\n\n# … Data` variant behind).
const WRAPPER_OPEN = "(?:%%\\n+#+ (?:Sketch Editor|SVGEdit) Data\\n+)";

// Either block (raw or compressed), including any wrapper opening(s) — and an
// auto-managed "## Linked Files" section — that precede it. Matching the opening
// too means rebuilding the block also migrates legacy (un-wrapped) files to the
// wrapped layout, and the `(?:svg|compressed-svg)` alternation lets a save in
// either direction rewrite whichever format currently exists. The `*` on the
// wrapper collapses duplicated/stray wrapper openings back into the single one
// buildBlock writes.
//
// The optional "## Linked Files" segment is the crucial part: reconcileLinkedFiles
// inserts that section *between* the wrapper opening and "## Drawing", so without
// matching it here the wrapper is no longer adjacent to "## Drawing" and would be
// left behind — buildBlock would then prepend a *second* wrapper, duplicating the
// "# … Data" heading on every save. Swallowing it lets the single fresh wrapper
// replace the whole region; reconcileLinkedFiles re-adds Linked Files immediately
// after, under that one surviving wrapper.
const BLOCK_REPLACE_REGEX = new RegExp(
  WRAPPER_OPEN + "*(?:## Linked Files\\n(?:.*\\n)*?)?(?:## Versions\\n(?:.*\\n)*?)?## Drawing\\n```(?:svg|compressed-svg)\\n[\\s\\S]*?\\n```\\s*\\n%%",
);

// Width to wrap the base64 payload at, so a compressed drawing is many modest
// lines rather than one enormous line. Whitespace is stripped before decompress.
const BASE64_LINE_WIDTH = 76;

/** Normalize CRLF (and lone CR) line endings to LF. The drawing-block regexes
 *  anchor on literal `\n`, so a file that arrived with Windows line endings
 *  (cross-device sync, an external editor, git autocrlf) would fail to match —
 *  the drawing would read as empty on open, then a save could persist that
 *  empty over the real content. Normalizing every read/write through here keeps
 *  the matching line-ending agnostic and rewrites the file to consistent LF
 *  (what Obsidian uses natively) on its next save. */
function normalizeEol(content: string): string {
  return content.replace(/\r\n?/g, "\n");
}

/** Extract the SVG string from a markdown drawing file. Returns null if not found. */
export function extractSvg(content: string): string | null {
  const normalized = normalizeEol(content);
  const c = COMPRESSED_BLOCK_REGEX.exec(normalized);
  if (c) return LZString.decompressFromBase64(c[1].replace(/\s+/g, "")) || null;
  const m = RAW_BLOCK_REGEX.exec(normalized);
  return m ? m[1] : null;
}

const OPEN_BLOCK_REGEX = /^## Drawing\n```(?:compressed-)?svg$/m;

/** A drawing block that is there but gives no SVG (cut off, or a payload that does not decompress). Not the same as no
 *  block at all, which is a new drawing: this one must not be written over with an empty canvas. */
export function isUnreadableDrawing(content: string): boolean {
  return OPEN_BLOCK_REGEX.test(normalizeEol(content)) && extractSvg(content) === null;
}

/** A drawing block with no end. replaceSvg cannot replace it, only append a second one behind it. */
export function isTruncatedDrawing(content: string): boolean {
  const normalized = normalizeEol(content);
  return OPEN_BLOCK_REGEX.test(normalized)
    && !RAW_BLOCK_REGEX.test(normalized)
    && !COMPRESSED_BLOCK_REGEX.test(normalized);
}

// Graphics elements that count as actual drawn content. Structural nodes
// (<g> layers, <title>, <defs>, <metadata>) are ignored so both the saved
// EMPTY_SVG and svgedit's empty-layer serialization read as "empty".
const DRAWABLE_SELECTOR =
  "path,rect,circle,ellipse,line,polyline,polygon,text,image,use,foreignObject";

/** True when an SVG drawing has no drawable content. Used to detect the
 *  empty-canvas state for the backup-recovery net (offer restore on an empty
 *  open) and to skip backing up empty canvases. */
export function isEmptyDrawing(svg: string): boolean {
  if (!svg || !svg.trim()) return true;
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  // A parse error means we can't tell — treat as non-empty so we neither nag
  // with a restore prompt nor skip a backup on questionable input.
  if (doc.querySelector("parsererror")) return false;
  return doc.querySelector(DRAWABLE_SELECTOR) === null;
}

/** Replace the SVG block in an existing markdown drawing file with new SVG content. */
export function replaceSvg(content: string, newSvg: string, compress: boolean): string {
  // Normalize line endings first so the block regex (anchored on `\n`) matches a
  // CRLF file and we replace the existing block rather than appending a duplicate.
  const normalized = normalizeEol(content);
  const block = buildBlock(newSvg, compress);
  if (BLOCK_REPLACE_REGEX.test(normalized)) {
    return normalized.replace(BLOCK_REPLACE_REGEX, () => block);
  }
  return normalized + "\n\n" + block;
}

function buildBlock(svg: string, compress: boolean): string {
  const fenceOpen = compress ? DRAWING_FENCE_COMPRESSED_OPEN : DRAWING_FENCE_OPEN;
  const payload = compress ? chunk(LZString.compressToBase64(svg), BASE64_LINE_WIDTH) : svg;
  return (
    `${SVGEDIT_SECTION_OPEN}\n\n` +
    `${DRAWING_SECTION_HEADING}\n${fenceOpen}\n${payload}\n${DRAWING_FENCE_CLOSE}\n${DRAWING_SECTION_END}`
  );
}

/** Break a string into newline-separated lines of at most `width` characters. */
function chunk(s: string, width: number): string {
  const lines: string[] = [];
  for (let i = 0; i < s.length; i += width) lines.push(s.slice(i, i + width));
  return lines.join("\n");
}

// ── Per-drawing canvas background ──────────────────────────────────────────────
// The canvas background color is svgedit editor chrome (a global `bkgd_color`
// pref), not part of the SVG document, so it resets to white whenever a fresh
// editor instance opens. To make it per-drawing, the plugin stamps the chosen
// color onto the saved root <svg> via CANVAS_BG_ATTR and restores it after load.

/** Read the persisted canvas background color from a saved SVG's root, or null. */
export function getCanvasBg(svg: string): string | null {
  const m = new RegExp(`<svg\\b[^>]*\\s${CANVAS_BG_ATTR}="([^"]*)"`).exec(svg);
  return m ? m[1] : null;
}

/**
 * Return `svg` with the canvas-background attribute set to `color` on the root
 * <svg>, or removed when `color` is null. Any existing attribute is replaced
 * first, so this is idempotent.
 */
export function setCanvasBg(svg: string, color: string | null): string {
  const stripped = svg.replace(
    new RegExp(`\\s${CANVAS_BG_ATTR}="[^"]*"`),
    "",
  );
  if (!color) return stripped;
  return stripped.replace(/<svg\b/, `<svg ${CANVAS_BG_ATTR}="${color}"`);
}

// ── Per-drawing plugin version (migrations) ────────────────────────────────────
// Stamped on save so a drawing carries the plugin version that last wrote it.
// Read on open to decide which one-time migrations (src/data/migrations.ts)
// still need to run, then stripped before the SVG reaches the live editor —
// bookkeeping only, not part of the document.

/** Read the plugin version stamped on a saved SVG's root, or null (predates
 *  version-stamping, or never saved by this plugin). */
export function getDrawingVersion(svg: string): string | null {
  const m = new RegExp(`<svg\\b[^>]*\\s${PLUGIN_VERSION_ATTR}="([^"]*)"`).exec(svg);
  return m ? m[1] : null;
}

/**
 * Return `svg` with the plugin-version attribute set to `version` on the root
 * <svg>, or removed when `version` is null. Any existing attribute is replaced
 * first, so this is idempotent.
 */
export function setDrawingVersion(svg: string, version: string | null): string {
  const stripped = svg.replace(
    new RegExp(`\\s${PLUGIN_VERSION_ATTR}="[^"]*"`),
    "",
  );
  if (!version) return stripped;
  return stripped.replace(/<svg\b/, `<svg ${PLUGIN_VERSION_ATTR}="${version}"`);
}

// A gradient canvas background can't be expressed as a CSS color, so the
// CANVAS_BG_ATTR token (and the bgColor threaded into the PNG exporter) carries
// the gradient's SVG markup base64-encoded behind this prefix. Solid colors are
// stored as-is; this keeps both forms in a single string channel.
const GRADIENT_BG_PREFIX = "gradient:";

/** Encode a gradient element's SVG markup into a CANVAS_BG_ATTR-safe token.
 *  Gradient markup is ASCII (tags, numeric offsets, hex colors), so plain
 *  base64 is sufficient and keeps the token free of quotes/whitespace. */
export function encodeGradientBg(gradientXml: string): string {
  return GRADIENT_BG_PREFIX + btoa(gradientXml);
}

/** Decode a CANVAS_BG_ATTR token to gradient markup, or null if it isn't one. */
export function decodeGradientBg(token: string): string | null {
  if (!token.startsWith(GRADIENT_BG_PREFIX)) return null;
  try {
    return atob(token.slice(GRADIENT_BG_PREFIX.length));
  } catch {
    return null;
  }
}

/** Parse a stored gradient's markup into a live element, wrapping it in an
 *  <svg> so the SVG namespace is guaranteed regardless of how it was
 *  serialized. Returns null on malformed input. */
export function parseGradientElement(gradientXml: string): Element | null {
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="http://www.w3.org/2000/svg">${gradientXml}</svg>`,
    "image/svg+xml",
  );
  if (doc.querySelector("parsererror")) return null;
  return doc.documentElement.firstElementChild;
}

/** Bake a gradient background into an SVG export string: add the gradient to
 *  <defs> and a full-canvas <rect> referencing it as the first (bottom-most)
 *  drawable element. Used so the PNG exporter can render the gradient through
 *  the SVG itself rather than via an (impossible) gradient ctx.fillStyle. */
export function bakeGradientIntoSvg(svg: string, gradientXml: string): string {
  const SVGNS = "http://www.w3.org/2000/svg";
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  if (doc.querySelector("parsererror")) return svg;
  const root = doc.documentElement;
  const grad = parseGradientElement(gradientXml);
  if (!grad) return svg;

  const id = "obsidian-canvas-bg-gradient";
  grad.setAttribute("id", id);
  let defs = root.querySelector("defs");
  if (!defs) {
    defs = doc.createElementNS(SVGNS, "defs");
    root.insertBefore(defs, root.firstChild);
  }
  defs.appendChild(doc.importNode(grad, true));

  const rect = doc.createElementNS(SVGNS, "rect");
  rect.setAttribute("x", "0");
  rect.setAttribute("y", "0");
  rect.setAttribute("width", "100%");
  rect.setAttribute("height", "100%");
  rect.setAttribute("fill", `url(#${id})`);
  root.insertBefore(rect, root.firstChild);

  return new XMLSerializer().serializeToString(doc);
}

// ── Per-drawing id namespacing (multi-instance fill bug) ───────────────────────
// Obsidian can mount several svgedit editors into the *same* document at once
// (split panes). SVG paint references (`fill="url(#id)"`, `filter`, `clip-path`,
// `href="#id"`, …) resolve document-wide to the *first* matching id, but every
// saved drawing carries ids minted from its own per-document counter (`svg_31`,
// `ellipse_1`, …). So a second drawing's gradient/filter fill binds to the first
// drawing's same-id element — usually not a paint server — and renders with no
// fill (white) until the first drawing closes. svgedit's own fix for external
// multi-instance hosts is the `se:nonce` mechanism: an `se:nonce` on the root
// makes every generated id `type_<nonce>_num`, and the editor honours a nonce it
// finds on load. We stamp a per-file nonce and rewrite the saved drawing's ids
// (and their references) to carry it, so concurrently open drawings never share
// an id. Idempotent: a drawing that already has `se:nonce` is left untouched.

// svgedit reads the nonce from this namespace (see Drawing's constructor).
const SE_NS = "http://svg-edit.googlecode.com";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";

/** A stable, compact numeric nonce derived from a string (the file path), so a
 *  given drawing keeps the same id namespace across opens and two different
 *  files get different namespaces. Random fallback for an unsaved (pathless)
 *  drawing, whose ids are transient until it is first written. */
function nonceFromSeed(seed: string): string {
  if (!seed) return String(Math.floor(Math.random() * 1e9) + 1);
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (Math.imul(31, h) + seed.charCodeAt(i)) | 0;
  // Keep it non-zero so the namespace is always visibly present.
  return String((h >>> 0) + 1);
}

/** Insert the nonce into an id at svgedit's position — before the first numeric
 *  run, matching its `type_<nonce>_num` scheme (`svg_31` → `svg_<n>_31`,
 *  `svg_7_blur` → `svg_<n>_7_blur`). Ids without a numeric run get the nonce
 *  suffixed, which is enough to make them unique. */
function namespaceId(id: string, nonce: string): string {
  const m = /^([A-Za-z][\w-]*?_)(\d)/.exec(id);
  if (m) return id.replace(/^([A-Za-z][\w-]*?_)(\d)/, `$1${nonce}_$2`);
  return `${id}_${nonce}`;
}

/** Reverse `namespaceId` for a known nonce: `svg_<nonce>_7_blur3` → `svg_7_blur3`
 *  (and the suffix form `id_<nonce>` → `id`). Lets a drawing that arrived with a
 *  stale nonce — e.g. created from a template that baked one in — be stripped
 *  back to bare ids before being re-stamped for the file it now lives in. */
function stripNonce(id: string, nonce: string): string {
  const infix = new RegExp(`^([A-Za-z][\\w-]*?_)${nonce}_(\\d)`);
  if (infix.test(id)) return id.replace(infix, "$1$2");
  const suffix = `_${nonce}`;
  if (id.endsWith(suffix)) return id.slice(0, -suffix.length);
  return id;
}

/**
 * Rewrite a saved drawing's element ids — and every `#id` reference in its
 * attribute values — to carry a per-file nonce, so it can't collide with another
 * drawing open in the same document. Stamps `se:nonce` on the root so svgedit
 * keeps minting matching ids for elements created during the session.
 *
 * The nonce is derived deterministically from the file path, so a drawing whose
 * baked-in nonce doesn't match its own path was copied in (e.g. created from a
 * template that already carried a namespace) — those re-stamp to the current
 * file's nonce, otherwise every note made from one template would share ids. A
 * no-op (returns the input) when the drawing already carries this file's nonce,
 * when it carries any nonce but we have no path to derive a stable one, or when
 * the SVG fails to parse.
 */
export function namespaceSvgIds(svg: string, seed: string): string {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  if (doc.querySelector("parsererror")) return svg;
  const root = doc.documentElement;
  const nonce = nonceFromSeed(seed);
  const existing = root.getAttributeNS(SE_NS, "nonce");
  // Already namespaced to this file's nonce, or carrying some nonce with no seed
  // to compute a stable replacement — leave it untouched either way.
  if (existing && (existing === nonce || !seed)) return svg;

  const idEls = Array.from(doc.querySelectorAll("[id]"));
  const map = new Map<string, string>();
  for (const el of idEls) {
    const oldId = el.getAttribute("id");
    if (!oldId) continue;
    const base = existing ? stripNonce(oldId, existing) : oldId;
    const newId = namespaceId(base, nonce);
    map.set(oldId, newId);
    el.setAttribute("id", newId);
  }
  if (map.size === 0 && !seed) {
    // Empty drawing with no ids and no path — nothing to namespace yet.
    return svg;
  }

  // Repoint every `#id` reference (url(#id), href="#id", clip-path, mask, …) by
  // rewriting it in any attribute value. The greedy \w+ captures the whole id
  // token, so `svg_3` and `svg_31` are never confused.
  if (map.size > 0) {
    for (const el of Array.from(doc.querySelectorAll("*"))) {
      for (const attr of Array.from(el.attributes)) {
        if (!attr.value.includes("#")) continue;
        const next = attr.value.replace(/#([A-Za-z][\w:.-]*)/g, (whole, id) =>
          map.has(id) ? `#${map.get(id)}` : whole,
        );
        if (next !== attr.value) attr.value = next;
      }
    }
  }

  root.setAttributeNS(XMLNS_NS, "xmlns:se", SE_NS);
  root.setAttributeNS(SE_NS, "se:nonce", nonce);
  return new XMLSerializer().serializeToString(doc);
}

// Matches the auto-managed "## Linked Files" section: the heading through every
// following line up to (but not including) the next structural anchor. The
// section now lives under the "# Sketch Editor Data" heading and directly above
// "## Drawing", so the new layout terminates on "## Drawing". The alternation
// also accepts the legacy layout, where the section sat above the
// "%%\n# Sketch Editor Data" opening; the lazy quantifier stops at whichever
// anchor comes first, so old files migrate cleanly on their next save.
// Multiline so ^ anchors each line.
const LINKED_FILES_BLOCK_REGEX = new RegExp(
  `^${escapeRegExp(LINKED_FILES_HEADING)}\\n(?:.*\\n)*?(?=^(?:${escapeRegExp(SVGEDIT_SECTION_OPEN)}|${escapeRegExp(DRAWING_SECTION_HEADING)}))`,
  "m",
);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Collect the distinct vault-link wikilink texts present in the SVG, in first-seen order. */
function collectVaultLinks(svg: string): string[] {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const seen = new Set<string>();
  const links: string[] = [];
  for (const el of Array.from(doc.querySelectorAll(`[${VAULT_LINK_ATTR}]`))) {
    const link = el.getAttribute(VAULT_LINK_ATTR)?.trim();
    if (link && !seen.has(link)) {
      seen.add(link);
      links.push(link);
    }
  }
  return links;
}

/**
 * Rebuild the auto-managed "## Linked Files" section to match the vault links
 * still present in the SVG. Links survive as long as ≥1 stamped element remains;
 * the section is removed entirely when none do. The section sits under the
 * "# Sketch Editor Data" heading and just above "## Drawing", inside the `%%`
 * comment. Obsidian still generates real backlinks for wikilinks inside a `%%`
 * comment, so keeping it there hides it from rendered output without losing the
 * backlinks.
 */
export function reconcileLinkedFiles(content: string, svg: string): string {
  // Strip any existing section first so we always rebuild from scratch.
  const stripped = content.replace(LINKED_FILES_BLOCK_REGEX, "");

  const links = collectVaultLinks(svg);
  if (links.length === 0) return stripped;

  const section =
    `${LINKED_FILES_HEADING}\n` + links.map((l) => `- [[${l}]]`).join("\n");

  if (stripped.includes(SVGEDIT_SECTION_OPEN)) {
    // Insert under the section heading; buildBlock writes "\n\n## Drawing" after
    // SVGEDIT_SECTION_OPEN, so the existing blank line separates us from it.
    // Function replacer so "$" sequences in link text aren't treated as patterns.
    return stripped.replace(
      SVGEDIT_SECTION_OPEN,
      () => `${SVGEDIT_SECTION_OPEN}\n\n${section}`,
    );
  }
  return stripped + "\n\n" + section + "\n";
}

// ── Drawing versioning (saved snapshots) ───────────────────────────────────────
// Up to MAX_DRAWING_SNAPSHOTS user-saved snapshots of the drawing, so a user
// debating how to style/organize a drawing can save a few candidates, switch
// the live canvas between them, and export any one for feedback. Stored as a
// single JSON array (optionally LZString-compressed, mirroring the
// "## Drawing" block's own svg/compressed-svg choice) under "## Versions",
// positioned just above "## Drawing" — same treatment as "## Linked Files".
// See SvgView.ts for the CRUD operations that maintain this list.

export interface DrawingSnapshot {
  id: string;
  name: string;
  /** ISO timestamp. */
  createdAt: string;
  svg: string;
  /** Saved automatically (by a script): its own pool, expires (see versions.ts). */
  auto?: boolean;
  /** The drawing as its file held it before a load dropped content: takes no manual slot and never expires. */
  original?: boolean;
  /**
   * The version the live canvas was last restored from or saved as (at most one per drawing). Exports carry its name as
   * a suffix (`drawing-<name>.png`), so switching versions never overwrites another version's image. None active: the
   * plain `drawing.png`.
   */
  active?: boolean;
}

const RAW_SNAPSHOTS_BLOCK_REGEX =
  /## Versions\n```versions-json\n([\s\S]*?)\n```/;
const COMPRESSED_SNAPSHOTS_BLOCK_REGEX =
  /## Versions\n```compressed-versions-json\n([\s\S]*?)\n```/;

// Matches the whole "## Versions" section, up to (but not including) the
// "## Drawing" heading it always sits directly above — mirrors
// LINKED_FILES_BLOCK_REGEX's "match to the next anchor" approach.
const VERSIONS_BLOCK_REGEX = new RegExp(
  `^${escapeRegExp(SNAPSHOTS_SECTION_HEADING)}\\n(?:.*\\n)*?(?=^${escapeRegExp(DRAWING_SECTION_HEADING)})`,
  "m",
);

function isDrawingSnapshot(v: unknown): v is DrawingSnapshot {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.id === "string" &&
    typeof s.name === "string" &&
    typeof s.createdAt === "string" &&
    typeof s.svg === "string"
  );
}

/** Extract the saved snapshot list from a markdown drawing file. Returns an
 *  empty array if the section is absent, unparseable, or malformed. */
export function extractSnapshots(content: string): DrawingSnapshot[] {
  const normalized = normalizeEol(content);
  const c = COMPRESSED_SNAPSHOTS_BLOCK_REGEX.exec(normalized);
  const raw = c
    ? LZString.decompressFromBase64(c[1].replace(/\s+/g, ""))
    : RAW_SNAPSHOTS_BLOCK_REGEX.exec(normalized)?.[1];
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isDrawingSnapshot) : [];
  } catch {
    return [];
  }
}

/**
 * Replace the "## Versions" section in a markdown drawing file with
 * `snapshots` (omitting the section entirely when the list is empty). Must be
 * called after replaceSvg, which rebuilds the whole wrapper region and
 * swallows (drops) any existing Versions section along the way — this
 * restores it, exactly mirroring how reconcileLinkedFiles restores
 * "## Linked Files" after the same replaceSvg call.
 */
export function replaceSnapshots(
  content: string,
  snapshots: DrawingSnapshot[],
  compress: boolean,
): string {
  const normalized = normalizeEol(content);
  const stripped = normalized.replace(VERSIONS_BLOCK_REGEX, "");
  if (snapshots.length === 0) return stripped;
  if (!stripped.includes(DRAWING_SECTION_HEADING)) return stripped;

  const fenceOpen = compress ? SNAPSHOTS_FENCE_COMPRESSED_OPEN : SNAPSHOTS_FENCE_OPEN;
  const json = JSON.stringify(snapshots);
  const payload = compress ? chunk(LZString.compressToBase64(json), BASE64_LINE_WIDTH) : json;
  const section = `${SNAPSHOTS_SECTION_HEADING}\n${fenceOpen}\n${payload}\n${SNAPSHOTS_FENCE_CLOSE}`;

  // Function replacer so "$" sequences in snapshot content aren't treated as
  // regex replacement patterns (same reasoning as reconcileLinkedFiles).
  return stripped.replace(DRAWING_SECTION_HEADING, () => `${section}\n\n${DRAWING_SECTION_HEADING}`);
}

/** A compact, sufficiently-unique id for a new snapshot (list identity across
 *  renames — not a cryptographic identifier). */
export function genSnapshotId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

// ── Vault-link rewriting (file renames) ────────────────────────────────────────
// Imported shapes carry their provenance as `data-vault-link="<linktext>"`
// attributes inside the (usually compressed) SVG, and "## Linked Files" is
// rebuilt from those attributes on every save. Obsidian's rename link-updater
// only rewrites the plain-text Linked Files section, so without this the next
// save regenerates the old, now-broken link. See fileSync.ts.

const VAULT_LINK_VALUE_REGEX = new RegExp(`(${VAULT_LINK_ATTR}=)(["'])(.*?)\\2`, "g");

function unescapeXmlAttr(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function escapeXmlAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
}

/**
 * Point every `data-vault-link` whose link base (the text before any `#frame`
 * suffix) satisfies `matches` at `newLink`, keeping the suffix. A string-level
 * rewrite of just those attribute values, so the rest of the SVG stays
 * byte-identical. Returns the input unchanged when nothing matched.
 */
export function rewriteVaultLinks(
  svg: string,
  matches: (base: string) => boolean,
  newLink: string,
): string {
  return svg.replace(VAULT_LINK_VALUE_REGEX, (whole, pre: string, quote: string, raw: string) => {
    const value = unescapeXmlAttr(raw).trim();
    const hashIdx = value.indexOf("#");
    const base = hashIdx >= 0 ? value.slice(0, hashIdx) : value;
    if (!matches(base)) return whole;
    const next = newLink + (hashIdx >= 0 ? value.slice(hashIdx) : "");
    return `${pre}${quote}${escapeXmlAttr(next)}${quote}`;
  });
}

/**
 * Apply `rewrite` to a drawing file's live SVG and every saved version, then
 * rebuild "## Linked Files" from the result. Keeps the file's existing
 * raw/compressed format. Returns null when nothing changed (so callers can skip
 * the write).
 */
export function rewriteDrawingVaultLinks(
  content: string,
  rewrite: (svg: string) => string,
): string | null {
  const normalized = normalizeEol(content);
  const svg = extractSvg(normalized);
  if (svg === null) return null;
  const snapshots = extractSnapshots(normalized);

  const nextSvg = rewrite(svg);
  let snapshotsChanged = false;
  const nextSnapshots = snapshots.map((s) => {
    const next = rewrite(s.svg);
    if (next === s.svg) return s;
    snapshotsChanged = true;
    return { ...s, svg: next };
  });
  if (nextSvg === svg && !snapshotsChanged) return null;

  const compress = COMPRESSED_BLOCK_REGEX.test(normalized);
  return replaceSnapshots(
    reconcileLinkedFiles(replaceSvg(normalized, nextSvg, compress), nextSvg),
    nextSnapshots,
    compress,
  );
}

/** Generate the initial markdown content for a brand-new drawing file. */
export function createDrawingTemplate(compress: boolean, svg?: string): string {
  const content = svg ?? EMPTY_SVG;
  return `---
${FRONTMATTER_KEY_PLUGIN}: ${FRONTMATTER_PLUGIN_VALUE}
tags:
  - svg
---

${SWITCH_NOTICE}

${buildBlock(content, compress)}
`;
}
