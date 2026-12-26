/**
 * Gloss (笺注) geometric mark as inline SVG (page frame + marginal gloss bar),
 * drawn in currentColor so it inherits the surrounding Zotero theme text color.
 */
const NS = "http://www.w3.org/2000/svg";

export const BRAND = "Gloss";
export const BRAND_ZH = "笺注";

export function logoMark(doc: Document, size = 14): SVGSVGElement {
  const svg = doc.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute(
    "style",
    "display:inline-block;vertical-align:middle;flex:none;overflow:visible",
  );
  const el = (tag: string, attrs: Record<string, string>) => {
    const node = doc.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.append(node);
  };
  el("rect", {
    x: "3.5",
    y: "3.5",
    width: "12.5",
    height: "17",
    rx: "2",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.8",
    "stroke-linejoin": "round",
  });
  el("line", {
    x1: "7",
    y1: "8.5",
    x2: "12.5",
    y2: "8.5",
    stroke: "currentColor",
    "stroke-width": "1.6",
    "stroke-linecap": "round",
  });
  el("line", {
    x1: "7",
    y1: "12",
    x2: "12.5",
    y2: "12",
    stroke: "currentColor",
    "stroke-width": "1.6",
    "stroke-linecap": "round",
  });
  el("line", {
    x1: "7",
    y1: "15.5",
    x2: "10.5",
    y2: "15.5",
    stroke: "currentColor",
    "stroke-width": "1.6",
    "stroke-linecap": "round",
  });
  el("line", {
    x1: "19.5",
    y1: "6.5",
    x2: "19.5",
    y2: "15.5",
    stroke: "currentColor",
    "stroke-width": "2.2",
    "stroke-linecap": "round",
  });
  return svg;
}
