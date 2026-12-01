import { describe, it, expect } from "vitest";
import { embedFonts } from "../../src/export/fonts";

const font = { family: "Architects Daughter", woff2Base64: "AAA" };
const svg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg">${inner}<text font-family="Architects Daughter">x</text></svg>`;

describe("embedFonts", () => {
  it("adds an @font-face for a font the SVG names", () => {
    expect(embedFonts(svg(""), [font])).toContain('@font-face{font-family:"Architects Daughter";src:url(data:font/woff2;base64,AAA)');
  });
  it("leaves the SVG alone when no listed font is named", () => {
    const s = '<svg xmlns="http://www.w3.org/2000/svg"><text font-family="Arial">x</text></svg>';
    expect(embedFonts(s, [font])).toBe(s);
  });
  it("does not embed a font the SVG already carries", () => {
    const s = svg("<defs><style>@font-face{font-family:Architects Daughter;font-style:normal;src:url(data:x);}</style></defs>");
    expect(embedFonts(s, [font])).toBe(s);
  });
});
