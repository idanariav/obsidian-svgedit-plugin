/**
 * Embed vault fonts into a standalone SVG. Anything rendered outside the
 * editor (an <img>, the PNG rasterizer, an exported .svg opened elsewhere) has
 * no access to the document's loaded fonts, so text falls back to a default
 * serif unless the font is carried inside the SVG as an @font-face rule.
 */
export interface EmbeddableFont {
  family: string;
  woff2Base64: string;
}

const SVGNS = "http://www.w3.org/2000/svg";

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Add an @font-face for each font the SVG names and doesn't already embed. */
export function embedFonts(svg: string, fonts: EmbeddableFont[]): string {
  const used = fonts.filter(
    (f) =>
      svg.includes(f.family) &&
      !new RegExp(`@font-face\\s*\\{[^}]*font-family:\\s*['"]?${escapeRegExp(f.family)}['"]?\\s*;`).test(svg),
  );
  if (!used.length) return svg;
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  const style = doc.createElementNS(SVGNS, "style");
  style.textContent = used
    .map((f) => `@font-face{font-family:"${f.family}";src:url(data:font/woff2;base64,${f.woff2Base64}) format("woff2")}`)
    .join("");
  root.insertBefore(style, root.firstChild);
  return new XMLSerializer().serializeToString(root);
}
