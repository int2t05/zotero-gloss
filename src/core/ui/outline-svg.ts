const SVG_NS = "http://www.w3.org/2000/svg";

export function makeSvgEl(
  doc: Document,
  tag: string,
  attrs: Record<string, string> = {},
): SVGElement {
  const el = doc.createElementNS(SVG_NS, tag) as SVGElement;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
