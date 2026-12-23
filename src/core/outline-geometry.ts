/**
 * 文章脉络锚点在 PDF 页面与视口上的基础几何与引文定位函数（PDF 用户空间左下角为原点）。
 * 纯函数模块，无 Zotero 运行时依赖，供单测直接以 .ts 扩展名加载。
 * SDT 结构树反查、标题匹配、裁剪图坐标互逆与公式分组见 ./outline-sdt-geometry.ts。
 */
// .ts extension: this module is also loaded directly by node --test
import { buildTextIndex, findQuoteSpan, type PdfChar } from "./text.ts";

export type Rect = number[];

export interface ViewportBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function unionRects(rects: Rect[]): Rect | null {
  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
  let found = false;
  for (const r of rects) {
    const [rx1, ry1, rx2, ry2] = r;
    if (rx1 === undefined || ry1 === undefined || rx2 === undefined || ry2 === undefined) continue;
    found = true;
    x1 = Math.min(x1, rx1, rx2);
    y1 = Math.min(y1, ry1, ry2);
    x2 = Math.max(x2, rx1, rx2);
    y2 = Math.max(y2, ry1, ry2);
  }
  return found ? [x1, y1, x2, y2] : null;
}

/** Expand [start, end] to the surrounding paragraph (bounded by paragraphBreakAfter), capped in length. */
export function paragraphRange(chars: PdfChar[], start: number, end: number, maxChars = 1400): [number, number] {
  let s = start;
  while (s > 0 && !chars[s - 1]?.paragraphBreakAfter && start - s < maxChars / 2) s--;
  let e = end;
  while (e < chars.length - 1 && !chars[e]?.paragraphBreakAfter && e - end < maxChars / 2) e++;
  return [s, e];
}

export interface Line {
  start: number;
  end: number;
  rect: Rect;
  text: string;
}

export function splitLines(chars: PdfChar[]): Line[] {
  const lines: Line[] = [];
  let s = 0;
  let text = "";
  const rects: Rect[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (!ch) continue;
    if (!ch.ignorable) {
      text += ch.u ?? ch.c ?? "";
      if (ch.spaceAfter) text += " ";
      rects.push(ch.rect);
    }
    if (ch.lineBreakAfter || ch.paragraphBreakAfter || i === chars.length - 1) {
      const rect = unionRects(rects);
      if (rect && text.trim()) lines.push({ start: s, end: i, rect, text: text.trim() });
      s = i + 1;
      text = "";
      rects.length = 0;
    }
  }
  return lines;
}

/** Body-text line (as opposed to axis labels, table cells, equation pieces). */
export function isProseLine(line: Line, columnWidth: number): boolean {
  const width = (line.rect[2] ?? 0) - (line.rect[0] ?? 0);
  if (width < columnWidth * 0.6) return false;
  const t = line.text;
  const cjk = (t.match(/[一-鿿]/g) || []).length;
  if (cjk >= 18) return true;
  const letters = (t.match(/[a-z]/g) || []).length;
  const words = t.split(/\s+/).filter((w) => /[a-z]{2,}/i.test(w)).length;
  const dense = t.replace(/\s/g, "").length || 1;
  return t.length >= 45 && words >= 7 && letters / dense >= 0.55;
}

/** Text column containing [x1, x2]: left / right half of a two-column page or the full width. */
export function columnBounds(chars: PdfChar[], x1: number, x2: number): [number, number] {
  let minX = Infinity;
  let maxX = -Infinity;
  for (const ch of chars) {
    if (ch.ignorable) continue;
    const rx1 = ch.rect[0];
    const rx2 = ch.rect[2];
    if (rx1 === undefined || rx2 === undefined) continue;
    minX = Math.min(minX, rx1);
    maxX = Math.max(maxX, rx2);
  }
  if (!Number.isFinite(minX)) return [x1, x2];
  const mid = (minX + maxX) / 2;
  const slack = (maxX - minX) * 0.03;
  if (x2 <= mid + slack) return [minX, mid];
  if (x1 >= mid - slack) return [mid, maxX];
  return [minX, maxX];
}

/**
 * Region of a figure / table given its caption char range: walk away from the
 * caption (up for figures, down for tables, with the other direction as fallback)
 * over non-prose lines until body text is reached.
 */
export function figureRegion(chars: PdfChar[], capStart: number, capEnd: number, kind: "figure" | "table"): Rect | null {
  const [ps, pe] = paragraphRange(chars, capStart, capEnd, 900);
  const capRects: Rect[] = [];
  for (let i = ps; i <= pe; i++) {
    const ch = chars[i];
    if (ch && !ch.ignorable) capRects.push(ch.rect);
  }
  const cap = unionRects(capRects);
  const [capX1, capY1, capX2, capY2] = cap ?? [];
  if (capX1 === undefined || capY1 === undefined || capX2 === undefined || capY2 === undefined) return null;
  const [cx1, cx2] = columnBounds(chars, capX1, capX2);
  const colW = cx2 - cx1;
  const lines = splitLines(chars).filter((l) => (l.start < ps || l.start > pe) && (l.rect[2] ?? -Infinity) > cx1 + 2 && (l.rect[0] ?? Infinity) < cx2 - 2);

  let pageTop = -Infinity;
  let pageBottom = Infinity;
  for (const ch of chars) {
    if (ch.ignorable) continue;
    const ry1 = ch.rect[1];
    const ry2 = ch.rect[3];
    if (ry1 === undefined || ry2 === undefined) continue;
    pageTop = Math.max(pageTop, ry2);
    pageBottom = Math.min(pageBottom, ry1);
  }

  const walk = (dir: "up" | "down"): Rect | null => {
    const cand =
      dir === "up"
        ? lines.filter((l) => (l.rect[1] ?? -Infinity) >= capY2 - 1).sort((a, b) => (a.rect[1] ?? 0) - (b.rect[1] ?? 0))
        : lines.filter((l) => (l.rect[3] ?? Infinity) <= capY1 + 1).sort((a, b) => (b.rect[3] ?? 0) - (a.rect[3] ?? 0));
    let edge = dir === "up" ? pageTop : pageBottom;
    const inside: Rect[] = [];
    for (const l of cand) {
      if (isProseLine(l, colW)) {
        edge = dir === "up" ? (l.rect[1] ?? edge) - 2 : (l.rect[3] ?? edge) + 2;
        break;
      }
      inside.push(l.rect);
    }
    const height = dir === "up" ? edge - capY2 : capY1 - edge;
    if (height < 24) return null;
    const u = unionRects(inside);
    const x1 = Math.max(cx1 - 4, Math.min(capX1, u?.[0] ?? capX1) - 4);
    const x2 = Math.min(cx2 + 4, Math.max(capX2, u?.[2] ?? capX2) + 4);
    // Graphics can be wider than their text; prefer the column width if the caption spans most of it
    const wide = capX2 - capX1 > colW * 0.5;
    return dir === "up"
      ? [wide ? cx1 - 4 : x1, capY1 - 2, wide ? cx2 + 4 : x2, edge]
      : [wide ? cx1 - 4 : x1, edge, wide ? cx2 + 4 : x2, capY2 + 2];
  };

  const order: ("up" | "down")[] = kind === "table" ? ["down", "up"] : ["up", "down"];
  for (const dir of order) {
    const r = walk(dir);
    if (r) return r.map((v) => Math.round(v * 100) / 100);
  }
  return [capX1, capY1, capX2, capY2].map((v) => Math.round(v * 100) / 100);
}

/** Drop degenerate client rects and merge boxes on the same visual line. */
export function mergeClientRects(rects: ViewportBox[]): ViewportBox[] {
  const valid = rects
    .filter((r) => r.right - r.left > 1 && r.bottom - r.top > 1)
    .map((r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }))
    .sort((a, b) => a.top - b.top || a.left - b.left);
  if (!valid.length) return [];
  const out: ViewportBox[] = [];
  for (const r of valid) {
    const prev = out[out.length - 1];
    if (prev) {
      const overlapY = Math.min(prev.bottom, r.bottom) - Math.max(prev.top, r.top);
      const minH = Math.min(prev.bottom - prev.top, r.bottom - r.top);
      if (overlapY >= minH * 0.5) {
        prev.left = Math.min(prev.left, r.left);
        prev.top = Math.min(prev.top, r.top);
        prev.right = Math.max(prev.right, r.right);
        prev.bottom = Math.max(prev.bottom, r.bottom);
        continue;
      }
    }
    out.push(r);
  }
  return out;
}

/**
 * Find normalized `quote` inside `text`, returning UTF-16 `[startOffset, endOffsetExclusive]`
 * suitable for building a DOM Range across text nodes.
 */
export function findNormalizedQuoteRange(text: string, quote: string): [number, number] | null {
  if (!text) return null;
  const idx = buildTextIndex(text);
  if (!idx.text) return null;
  const span = findQuoteSpan(idx.text, quote, { minLength: 4 });
  if (!span) return null;
  const startOffset = idx.map[span[0]];
  const lastOffset = idx.map[span[1]];
  if (startOffset === undefined || lastOffset === undefined) return null;
  const cp = text.codePointAt(lastOffset);
  const charLen = cp !== undefined && cp > 0xffff ? 2 : 1;
  return [startOffset, lastOffset + charLen];
}
