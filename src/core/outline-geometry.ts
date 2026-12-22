/**
 * Geometry for outline anchors on a PDF page (PDF user space: origin bottom-left,
 * rects are [x1, y1, x2, y2] with y2 the top). Pure — unit-tested.
 */
// .ts extension: this module is also loaded directly by node --test
import { normalizeForMatch, type PdfChar } from "./text.ts";

export type Rect = number[];

export interface ViewportBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function unionRects(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rects) {
    x1 = Math.min(x1, r[0], r[2]);
    y1 = Math.min(y1, r[1], r[3]);
    x2 = Math.max(x2, r[0], r[2]);
    y2 = Math.max(y2, r[1], r[3]);
  }
  return [x1, y1, x2, y2];
}

/** Expand [start, end] to the surrounding paragraph (bounded by paragraphBreakAfter), capped in length. */
export function paragraphRange(chars: PdfChar[], start: number, end: number, maxChars = 1400): [number, number] {
  let s = start;
  while (s > 0 && !chars[s - 1].paragraphBreakAfter && start - s < maxChars / 2) s--;
  let e = end;
  while (e < chars.length - 1 && !chars[e].paragraphBreakAfter && e - end < maxChars / 2) e++;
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
  const width = line.rect[2] - line.rect[0];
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
    minX = Math.min(minX, ch.rect[0]);
    maxX = Math.max(maxX, ch.rect[2]);
  }
  if (!isFinite(minX)) return [x1, x2];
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
  for (let i = ps; i <= pe; i++) if (!chars[i].ignorable) capRects.push(chars[i].rect);
  const cap = unionRects(capRects);
  if (!cap) return null;
  const [cx1, cx2] = columnBounds(chars, cap[0], cap[2]);
  const colW = cx2 - cx1;
  const lines = splitLines(chars).filter((l) => (l.start < ps || l.start > pe) && l.rect[2] > cx1 + 2 && l.rect[0] < cx2 - 2);

  let pageTop = -Infinity;
  let pageBottom = Infinity;
  for (const ch of chars) {
    if (ch.ignorable) continue;
    pageTop = Math.max(pageTop, ch.rect[3]);
    pageBottom = Math.min(pageBottom, ch.rect[1]);
  }

  const walk = (dir: "up" | "down"): Rect | null => {
    const cand =
      dir === "up"
        ? lines.filter((l) => l.rect[1] >= cap[3] - 1).sort((a, b) => a.rect[1] - b.rect[1])
        : lines.filter((l) => l.rect[3] <= cap[1] + 1).sort((a, b) => b.rect[3] - a.rect[3]);
    let edge = dir === "up" ? pageTop : pageBottom;
    const inside: Rect[] = [];
    for (const l of cand) {
      if (isProseLine(l, colW)) {
        edge = dir === "up" ? l.rect[1] - 2 : l.rect[3] + 2;
        break;
      }
      inside.push(l.rect);
    }
    const height = dir === "up" ? edge - cap[3] : cap[1] - edge;
    if (height < 24) return null;
    const u = unionRects(inside);
    const x1 = Math.max(cx1 - 4, Math.min(cap[0], u ? u[0] : cap[0]) - 4);
    const x2 = Math.min(cx2 + 4, Math.max(cap[2], u ? u[2] : cap[2]) + 4);
    // Graphics can be wider than their text; prefer the column width if the caption spans most of it
    const wide = cap[2] - cap[0] > colW * 0.5;
    return dir === "up"
      ? [wide ? cx1 - 4 : x1, cap[1] - 2, wide ? cx2 + 4 : x2, edge]
      : [wide ? cx1 - 4 : x1, edge, wide ? cx2 + 4 : x2, cap[3] + 2];
  };

  const order: ("up" | "down")[] = kind === "table" ? ["down", "up"] : ["up", "down"];
  for (const dir of order) {
    const r = walk(dir);
    if (r) return r.map((v) => Math.round(v * 100) / 100);
  }
  return cap.map((v) => Math.round(v * 100) / 100);
}

// ---------------------------------------------------------------------------
// SDT (Zotero Reading Mode) geometry & text helpers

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

function pdfOverlapRatio(a: Rect, b: Rect): number {
  const ax1 = Math.min(a[0], a[2]);
  const ay1 = Math.min(a[1], a[3]);
  const ax2 = Math.max(a[0], a[2]);
  const ay2 = Math.max(a[1], a[3]);
  const bx1 = Math.min(b[0], b[2]);
  const by1 = Math.min(b[1], b[3]);
  const bx2 = Math.max(b[0], b[2]);
  const by2 = Math.max(b[1], b[3]);
  const w = Math.min(ax2, bx2) - Math.max(ax1, bx1);
  const h = Math.min(ay2, by2) - Math.max(ay1, by1);
  if (w <= 0 || h <= 0) return 0;
  const areaA = Math.max(1e-6, (ax2 - ax1) * (ay2 - ay1));
  const areaB = Math.max(1e-6, (bx2 - bx1) * (by2 - by1));
  return (w * h) / Math.min(areaA, areaB);
}

function pdfCenterDistSq(a: Rect, b: Rect): number {
  const ax = (a[0] + a[2]) / 2;
  const ay = (a[1] + a[3]) / 2;
  const bx = (b[0] + b[2]) / 2;
  const by = (b[1] + b[3]) / 2;
  return (ax - bx) ** 2 + (ay - by) ** 2;
}

function isMediaSdtNode(node: any): boolean {
  const type = typeof node?.type === "string" ? node.type : "";
  if (/^(figure|image|table|crop|math|diagram|equation)$/i.test(type)) return true;
  return !!(node?.image || node?.sourceCrop || node?.caption);
}

/**
 * Find the best matching `data-ref-path` inside Zotero's SDT tree for a PDF rect on `pageIndex`.
 * Scopes traversal to `catalog.pages[pageIndex].contentRange` when available.
 */
export function findSdtBlockForRect(
  structure: any,
  pageIndex: number,
  targetRect: Rect,
  preferMedia = false,
): string | null {
  const content = structure?.content;
  if (!Array.isArray(content) || !content.length) return null;

  let startIdx = 0;
  let endIdx = content.length - 1;
  const range = structure?.catalog?.pages?.[pageIndex]?.contentRange;
  if (Array.isArray(range) && range.length >= 2) {
    const s = Array.isArray(range[0]) ? Number(range[0][0]) : Number(range[0]);
    const e = Array.isArray(range[1]) ? Number(range[1][0]) : Number(range[1]);
    if (Number.isInteger(s) && Number.isInteger(e) && e >= s) {
      startIdx = Math.max(0, s);
      endIdx = Math.min(content.length - 1, e);
    }
  }

  let bestPath: string | null = null;
  let bestScore = 0;
  let bestDist = Infinity;

  const visit = (node: any, path: string, depth: number) => {
    if (!node || typeof node !== "object") return;
    const pageRects = node.anchor?.pageRects ?? node.pageRects;
    if (Array.isArray(pageRects)) {
      let maxOverlap = 0;
      let minDist = Infinity;
      for (const pr of pageRects) {
        if (!Array.isArray(pr) || pr.length < 5 || pr[0] !== pageIndex) continue;
        const rect = [Number(pr[1]), Number(pr[2]), Number(pr[3]), Number(pr[4])];
        const ov = pdfOverlapRatio(targetRect, rect);
        if (ov > maxOverlap) {
          maxOverlap = ov;
          minDist = pdfCenterDistSq(targetRect, rect);
        } else if (ov > 0 && ov === maxOverlap) {
          minDist = Math.min(minDist, pdfCenterDistSq(targetRect, rect));
        }
      }
      if (maxOverlap > 0) {
        const mediaBonus = preferMedia && isMediaSdtNode(node) ? 1.5 : 0;
        const depthBonus = preferMedia ? 0 : Math.min(0.15, depth * 0.03);
        const score = maxOverlap + mediaBonus + depthBonus;
        if (score > bestScore + 1e-6 || (Math.abs(score - bestScore) <= 1e-6 && minDist < bestDist)) {
          bestScore = score;
          bestDist = minDist;
          bestPath = path;
        }
      }
    }
    if (Array.isArray(node.content)) {
      for (let i = 0; i < node.content.length; i++) {
        visit(node.content[i], `${path}.${i}`, depth + 1);
      }
    }
  };

  for (let i = startIdx; i <= endIdx; i++) {
    visit(content[i], String(i), 0);
  }
  return bestPath;
}

/** Resolve an SDT block's `data-ref-path` back to its source PDF pageIndex and unioned rect. */
export function getSdtBlockSourceInfo(
  structure: any,
  refPath: string,
): { pageIndex: number; rect: Rect } | null {
  const parts = String(refPath || "")
    .split(".")
    .filter(Boolean)
    .map((n) => Number(n));
  if (!parts.length || parts.some((n) => !Number.isInteger(n) || n < 0)) return null;
  let node: any = { content: structure?.content };
  for (const idx of parts) {
    if (!Array.isArray(node?.content) || idx >= node.content.length) return null;
    node = node.content[idx];
  }
  const pageRects = node?.anchor?.pageRects ?? node?.pageRects;
  if (!Array.isArray(pageRects) || !pageRects.length) return null;
  const first = pageRects.find((pr: any) => Array.isArray(pr) && pr.length >= 5 && Number.isInteger(Number(pr[0])));
  if (!first) return null;
  const pageIndex = Number(first[0]);
  const rects = pageRects
    .filter((pr: any) => Array.isArray(pr) && pr.length >= 5 && Number(pr[0]) === pageIndex)
    .map((pr: any) => [Number(pr[1]), Number(pr[2]), Number(pr[3]), Number(pr[4])]);
  const rect = unionRects(rects);
  return rect ? { pageIndex, rect } : null;
}

/**
 * Find normalized `quote` inside `text`, returning UTF-16 `[startOffset, endOffsetExclusive]`
 * suitable for building a DOM Range across text nodes.
 */
export function findNormalizedQuoteRange(text: string, quote: string): [number, number] | null {
  const q = normalizeForMatch(quote).replace(/…|\.\.\./g, "");
  if (q.length < 4 || !text) return null;

  let norm = "";
  const map: number[] = [];
  let i = 0;
  for (const ch of text) {
    const n = normalizeForMatch(ch);
    for (const c of n) {
      norm += c;
      map.push(i);
    }
    i += ch.length;
  }
  if (!norm) return null;

  const spanOf = (startNorm: number, endNormInclusive: number): [number, number] => {
    const startOffset = map[startNorm];
    const lastOffset = map[endNormInclusive];
    const cp = text.codePointAt(lastOffset);
    const charLen = cp !== undefined && cp > 0xffff ? 2 : 1;
    return [startOffset, lastOffset + charLen];
  };

  const pos = norm.indexOf(q);
  if (pos !== -1) return spanOf(pos, pos + q.length - 1);

  for (const frac of [0.4, 0.25]) {
    const n = Math.max(8, Math.floor(q.length * frac));
    if (n >= q.length) continue;
    const head = q.slice(0, n);
    const tail = q.slice(-n);
    let h = norm.indexOf(head);
    while (h !== -1) {
      const t = norm.indexOf(tail, h + n);
      if (t !== -1 && t + n - h <= q.length * 1.6) {
        return spanOf(h, t + n - 1);
      }
      h = norm.indexOf(head, h + 1);
    }
  }
  return null;
}

/** 规范化大纲/章节标题文本，便于跨格式（罗马数字、编号、标点、大小写）精准匹配 */
function normalizeHeadingText(text: string): { full: string; core: string } {
  const full = String(text || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .trim();
  // 去掉开头的章节编号（如 "iii ", "2 1 ", "a ", "section 3 "）
  const core = full
    .replace(/^(?:section|chapter|appendix)\s+/i, "")
    .replace(/^(?:[ivxlcdm]+|\d+(?:\s+\d+)*|[a-z])\s+/i, "")
    .trim();
  return { full, core: core || full };
}

/**
 * 评估候选标题文本与大纲项标题的匹配分（0 = 不匹配，1 = 精确匹配）。
 * 优先精确/去编号匹配，兼顾前缀与包含关系，避免短词误命中长正文。
 */
export function scoreOutlineTitleMatch(outlineTitle: string, candidateText: string): number {
  const o = normalizeHeadingText(outlineTitle);
  const c = normalizeHeadingText(candidateText);
  if (!o.full || !c.full) return 0;
  if (o.full === c.full) return 1.0;
  if (o.core.length >= 3 && (o.core === c.core || o.core === c.full || o.full === c.core)) return 0.96;
  // 候选文本明显长于标题（如正文首段包含标题），只允许前缀命中且长度比合理
  const lenRatio = c.full.length / Math.max(1, o.full.length);
  if (o.full.length >= 4 && c.full.startsWith(o.full) && lenRatio <= 2.2) return 0.9;
  if (o.core.length >= 4 && c.core.startsWith(o.core) && c.core.length / o.core.length <= 2.2) return 0.86;
  if (o.core.length >= 5 && c.full.includes(o.core) && lenRatio <= 2.5) return 0.78;
  if (c.core.length >= 5 && o.full.includes(c.core) && o.full.length / c.core.length <= 2.2) return 0.72;
  return 0;
}

export interface ReadingHeading {
  index: number;
  text: string;
  heading: boolean;
  depth?: number;
}

/** 只在有编号和关键词双重证据时允许缩写。并列时交回原生引用或坐标。 */
export function matchReadingHeading(
  title: string,
  candidates: ReadingHeading[],
  page: [number, number] | null,
  ref?: number,
  hint?: { depth?: number; after?: number; before?: number },
): number | null {
  const target = normalizeHeadingText(title);
  const prefix = (t: typeof target) => t.full.slice(0, t.full.length - t.core.length).trim();
  const number = prefix(target);
  const words = target.core.split(" ").filter(w => w.length > 1 && !/^(the|and|of|for|in|on|to)$/.test(w));
  let best = 0;
  let result: number | null = null;
  for (const c of candidates) {
    if (c.text.length > (c.heading ? 260 : 140) || /^[A-Z]$/.test(c.text)) continue;
    const local = page && c.index >= page[0] && c.index <= page[1];
    const other = normalizeHeadingText(c.text);
    const sameNumber = number && number === prefix(other);
    let score = scoreOutlineTitleMatch(title, c.text);
    if (score < 0.95) {
      if (!local || !c.heading || !sameNumber) continue;
      const tokens = new Set(other.core.split(" "));
      const common = words.filter(w => tokens.has(w));
      if (!common.some(w => w.length >= 5) && common.length < 2) continue;
      score = 0.75 + 0.15 * common.length / words.length;
    }
    if (!c.heading && !local && c.index !== ref) continue;
    score += (local ? 0.25 : 0) + (c.heading ? 0.05 : 0) + (c.index === ref ? 0.4 : 0);
    if (hint?.depth && hint.depth === c.depth) score += .01;
    if (hint?.after !== undefined && hint.before !== undefined && hint.after < c.index && c.index < hint.before) score += .02;
    if (score > best) {
      best = score;
      result = c.index;
    } else if (score === best) result = null;
  }
  return result;
}

export function readingPageSpan(range: any): [number, number] | null {
  if (!Array.isArray(range) || range.length !== 2) return null;
  const [a, b] = range;
  const first = Array.isArray(a) ? a[0] : a;
  const last = Array.isArray(b) ? b[0] - (b.length === 1 ? 1 : 0) : b;
  if (!Number.isInteger(first) || !Number.isInteger(last) || last < first || JSON.stringify(a) === JSON.stringify(b)) return null;
  return [first, last];
}

/**
 * 在 SDT 结构树中按 PDF 坐标点 `(x, y)` 查找同页最接近的块（优先位于锚点下方不远处的标题块）。
 * 专门修正 LaTeX hyperref 书签锚点略高于标题基线、导致矩形无重叠而回退页首的偏差。
 */
export function findNearestSdtBlockForPoint(
  structure: any,
  pageIndex: number,
  point: { x?: number | null; y?: number | null },
): string | null {
  const content = structure?.content;
  if (!Array.isArray(content) || !content.length) return null;
  if (typeof point.y !== "number" || !Number.isFinite(point.y)) return null;

  let startIdx = 0;
  let endIdx = content.length - 1;
  const range = structure?.catalog?.pages?.[pageIndex]?.contentRange;
  if (Array.isArray(range) && range.length >= 2) {
    const s = Array.isArray(range[0]) ? Number(range[0][0]) : Number(range[0]);
    const e = Array.isArray(range[1]) ? Number(range[1][0]) : Number(range[1]);
    if (Number.isInteger(s) && Number.isInteger(e) && e >= s) {
      startIdx = Math.max(0, s);
      endIdx = Math.min(content.length - 1, e);
    }
  }

  const targetY = point.y;
  const targetX = typeof point.x === "number" && Number.isFinite(point.x) && point.x > 5 ? point.x : null;
  let bestPath: string | null = null;
  let bestCost = Infinity;

  const visit = (node: any, path: string) => {
    if (!node || typeof node !== "object") return;
    const pageRects = node.anchor?.pageRects ?? node.pageRects;
    if (Array.isArray(pageRects)) {
      const samePage = pageRects.filter((pr: any) => Array.isArray(pr) && pr.length >= 5 && Number(pr[0]) === pageIndex);
      if (samePage.length) {
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const pr of samePage) {
          minX = Math.min(minX, Number(pr[1]), Number(pr[3]));
          maxX = Math.max(maxX, Number(pr[1]), Number(pr[3]));
          minY = Math.min(minY, Number(pr[2]), Number(pr[4]));
          maxY = Math.max(maxY, Number(pr[2]), Number(pr[4]));
        }
        // PDF 坐标系 y 向上增大：hyperref 锚点 targetY 通常略高于标题顶边 maxY
        let dy: number;
        if (targetY >= minY - 4 && targetY <= maxY + 4) {
          dy = 0;
        } else if (targetY > maxY) {
          // 块在锚点下方（常见情况）
          dy = targetY - maxY;
        } else {
          // 块在锚点上方（给予额外惩罚，避免选到前一段尾部）
          dy = (minY - targetY) * 1.8 + 18;
        }
        let dx = 0;
        if (targetX !== null) {
          if (targetX < minX - 24) dx = (minX - targetX) * 0.6;
          else if (targetX > maxX + 24) dx = (targetX - maxX) * 0.6;
        }
        const headingBonus = node.type === "heading" ? -14 : 0;
        const cost = dy + dx + headingBonus;
        if (cost < bestCost) {
          bestCost = cost;
          bestPath = path;
        }
      }
    }
    if (Array.isArray(node.content)) {
      for (let i = 0; i < node.content.length; i++) {
        visit(node.content[i], `${path}.${i}`);
      }
    }
  };

  for (let i = startIdx; i <= endIdx; i++) {
    visit(content[i], String(i));
  }
  return bestPath;
}

type CropBox = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

/** 将完全位于单幅原生裁剪图内的选区还原到 PDF，跨界时仅保留截图。 */
export function mapCropSelection(source: number[], image: CropBox, selection: CropBox, rotation = 0): number[] {
  const w = image.right - image.left, h = image.bottom - image.top;
  if (!(w > 0 && h > 0) || ![0, 90, 180, 270].includes(rotation)) return [];
  const [x1, y1, x2, y2] = source;
  if (!(x2 > x1 && y2 > y1)) return [];
  const point = (x: number, y: number) => {
    const u = (x - image.left) / w, v = (y - image.top) / h;
    const [a, b] = rotation === 90 ? [v, u] : rotation === 180 ? [1-u, v] : rotation === 270 ? [1-v, 1-u] : [u, 1-v];
    return [x1 + a * (x2 - x1), y1 + b * (y2 - y1)];
  };
  if (selection.left < image.left || selection.right > image.right || selection.top < image.top || selection.bottom > image.bottom) return [];
  const [l, t] = point(selection.left, selection.top);
  const [r, b] = point(selection.right, selection.bottom);
  return [Math.min(l,r), Math.min(t,b), Math.max(l,r), Math.max(t,b)];
}

/** PDF 图片批注在裁剪图内的相对范围，与 mapCropSelection 互逆。 */
export function cropAnnotationBox(source: number[], rect: number[], rotation = 0): CropBox | null {
  const [x, y, r, t] = source;
  const [l, b, right, top] = rect;
  if (!(x <= l && l < right && right <= r && y <= b && b < top && top <= t)) return null;
  const u = (l-x)/(r-x), v = (b-y)/(t-y), w = (right-x)/(r-x), h = (top-y)/(t-y);
  switch (rotation) {
    case 0: return { left: u, top: 1-h, right: w, bottom: 1-v };
    case 90: return { left: v, top: u, right: h, bottom: w };
    case 180: return { left: 1-w, top: v, right: 1-u, bottom: h };
    case 270: return { left: 1-h, top: 1-w, right: 1-v, bottom: 1-u };
    default: return null;
  }
}

/** 同栏相邻公式、被拆出的行内公式和它们重叠的正文，按原 PDF 连续裁剪。 */
export function formulaGroups(content: any[]) {
  const groups: { first: number; last: number; pageIndex: number; rect: Rect }[] = [];
  const boxes = content.map(block => {
    const rows = block?.anchor?.pageRects;
    if (rows?.length !== 1 || !["math", "paragraph"].includes(block.type) || block.flowClass === "excluded"
        || block.nextPart || block.previousPart) return null;
    const row = rows[0];
    if (!Array.isArray(row) || row.length !== 5 || !row.every(Number.isFinite)) return null;
    const [page, l, b, r, t] = row;
    if (r <= l || t <= b) return null;
    const fragment = block.type === "paragraph" && t-b < 40 &&
      /[=∈]/.test(block.content?.map((x: any) => x.text).join("") || "");
    return { page, l, b, r, t, math: block.type === "math", fragment };
  });
  for (let first = 0; first < boxes.length; first++) {
    const start = boxes[first];
    if (!start) continue;
    let { l, b, r, t } = start;
    let last = first;
    while (last + 1 < boxes.length) {
      const prev = boxes[last]!, next = boxes[last+1];
      if (!next || next.page !== start.page || !(prev.math || next.math)) break;
      const overlap = Math.min(r, next.r) - Math.max(l, next.l);
      const vertical = Math.min(t, next.t) - Math.max(b, next.b);
      const formula = (prev.math || prev.fragment) && (next.math || next.fragment);
      if (overlap < (formula ? -4 : 1) || vertical < (formula ? (next.fragment ? -19 : -12) : 2)) break;
      if (Math.max(t, next.t) - Math.min(b, next.b) > 260) break;
      l = Math.min(l, next.l);
      b = Math.min(b, next.b);
      r = Math.max(r, next.r);
      t = Math.max(t, next.t);
      last++;
    }
    if (last > first) {
      groups.push({ first, last, pageIndex: start.page, rect: [l-1, b-1, r+1, t+1] });
      first = last;
    }
  }
  return groups;
}
