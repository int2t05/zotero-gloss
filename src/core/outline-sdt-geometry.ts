/**
 * Zotero 阅读模式（SDT）结构树反查、标题匹配、裁剪图坐标互逆与公式分组。
 * 纯函数模块，无 Zotero 运行时依赖，供单测直接以 .ts 扩展名加载。
 */
// .ts extension: this module is also loaded directly by node --test
import { normalizeRect } from "./text.ts";
import { unionRects, type Rect } from "./outline-geometry.ts";

/** 将 SDT `catalog.pages[pageIndex].contentRange` 裁剪到有效的根内容索引区间。 */
function resolvePageContentRange(
  structure: any,
  pageIndex: number,
  contentLength: number,
): [number, number] {
  const range = structure?.catalog?.pages?.[pageIndex]?.contentRange;
  if (Array.isArray(range) && range.length >= 2) {
    const s = Array.isArray(range[0]) ? Number(range[0][0]) : Number(range[0]);
    const e = Array.isArray(range[1]) ? Number(range[1][0]) : Number(range[1]);
    if (Number.isInteger(s) && Number.isInteger(e) && e >= s) {
      return [Math.max(0, s), Math.min(contentLength - 1, e)];
    }
  }
  return [0, contentLength - 1];
}

function pdfOverlapRatio(a: Rect, b: Rect): number {
  const [ax1, ay1, ax2, ay2] = normalizeRect(a);
  const [bx1, by1, bx2, by2] = normalizeRect(b);
  const w = Math.min(ax2, bx2) - Math.max(ax1, bx1);
  const h = Math.min(ay2, by2) - Math.max(ay1, by1);
  if (w <= 0 || h <= 0) return 0;
  const areaA = Math.max(1e-6, (ax2 - ax1) * (ay2 - ay1));
  const areaB = Math.max(1e-6, (bx2 - bx1) * (by2 - by1));
  return (w * h) / Math.min(areaA, areaB);
}

function pdfCenterDistSq(a: Rect, b: Rect): number {
  const [ax1, ay1, ax2, ay2] = a;
  const [bx1, by1, bx2, by2] = b;
  const ax = (ax1 + ax2) / 2;
  const ay = (ay1 + ay2) / 2;
  const bx = (bx1 + bx2) / 2;
  const by = (by1 + by2) / 2;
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

  const [startIdx, endIdx] = resolvePageContentRange(structure, pageIndex, content.length);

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
        const rect: Rect = [Number(pr[1]), Number(pr[2]), Number(pr[3]), Number(pr[4])];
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
        if (
          score > bestScore + 1e-6 ||
          (Math.abs(score - bestScore) <= 1e-6 && minDist < bestDist)
        ) {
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
  const first = pageRects.find(
    (pr: any) => Array.isArray(pr) && pr.length >= 5 && Number.isInteger(Number(pr[0])),
  );
  if (!first) return null;
  const pageIndex = Number(first[0]);
  const rects = pageRects
    .filter((pr: any) => Array.isArray(pr) && pr.length >= 5 && Number(pr[0]) === pageIndex)
    .map((pr: any) => [Number(pr[1]), Number(pr[2]), Number(pr[3]), Number(pr[4])]);
  const rect = unionRects(rects);
  return rect ? { pageIndex, rect } : null;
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
  if (o.core.length >= 3 && (o.core === c.core || o.core === c.full || o.full === c.core))
    return 0.96;
  // 候选文本明显长于标题（如正文首段包含标题），只允许前缀命中且长度比合理
  const lenRatio = c.full.length / Math.max(1, o.full.length);
  if (o.full.length >= 4 && c.full.startsWith(o.full) && lenRatio <= 2.2) return 0.9;
  if (o.core.length >= 4 && c.core.startsWith(o.core) && c.core.length / o.core.length <= 2.2)
    return 0.86;
  if (o.core.length >= 5 && c.full.includes(o.core) && lenRatio <= 2.5) return 0.78;
  if (c.core.length >= 5 && o.full.includes(c.core) && o.full.length / c.core.length <= 2.2)
    return 0.72;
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
  const words = target.core
    .split(" ")
    .filter((w) => w.length > 1 && !/^(the|and|of|for|in|on|to)$/.test(w));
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
      const common = words.filter((w) => tokens.has(w));
      if (!common.some((w) => w.length >= 5) && common.length < 2) continue;
      score = 0.75 + (0.15 * common.length) / words.length;
    }
    if (!c.heading && !local && c.index !== ref) continue;
    score += (local ? 0.25 : 0) + (c.heading ? 0.05 : 0) + (c.index === ref ? 0.4 : 0);
    if (hint?.depth && hint.depth === c.depth) score += 0.01;
    if (
      hint?.after !== undefined &&
      hint.before !== undefined &&
      hint.after < c.index &&
      c.index < hint.before
    )
      score += 0.02;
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
  if (
    !Number.isInteger(first) ||
    !Number.isInteger(last) ||
    last < first ||
    JSON.stringify(a) === JSON.stringify(b)
  )
    return null;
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

  const [startIdx, endIdx] = resolvePageContentRange(structure, pageIndex, content.length);

  const targetY = point.y;
  const targetX =
    typeof point.x === "number" && Number.isFinite(point.x) && point.x > 5 ? point.x : null;
  let bestPath: string | null = null;
  let bestCost = Infinity;

  const visit = (node: any, path: string) => {
    if (!node || typeof node !== "object") return;
    const pageRects = node.anchor?.pageRects ?? node.pageRects;
    if (Array.isArray(pageRects)) {
      const samePage = pageRects.filter(
        (pr: any) => Array.isArray(pr) && pr.length >= 5 && Number(pr[0]) === pageIndex,
      );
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
export function mapCropSelection(
  source: number[],
  image: CropBox,
  selection: CropBox,
  rotation = 0,
): number[] {
  const w = image.right - image.left,
    h = image.bottom - image.top;
  if (!(w > 0 && h > 0) || ![0, 90, 180, 270].includes(rotation)) return [];
  const [x1, y1, x2, y2] = source;
  if (
    x1 === undefined ||
    y1 === undefined ||
    x2 === undefined ||
    y2 === undefined ||
    !(x2 > x1 && y2 > y1)
  )
    return [];
  const point = (x: number, y: number): [number, number] => {
    const u = (x - image.left) / w,
      v = (y - image.top) / h;
    const [a, b] =
      rotation === 90
        ? [v, u]
        : rotation === 180
          ? [1 - u, v]
          : rotation === 270
            ? [1 - v, 1 - u]
            : [u, 1 - v];
    return [x1 + a * (x2 - x1), y1 + b * (y2 - y1)];
  };
  if (
    selection.left < image.left ||
    selection.right > image.right ||
    selection.top < image.top ||
    selection.bottom > image.bottom
  )
    return [];
  const [l, t] = point(selection.left, selection.top);
  const [r, b] = point(selection.right, selection.bottom);
  return [Math.min(l, r), Math.min(t, b), Math.max(l, r), Math.max(t, b)];
}

/** PDF 图片批注在裁剪图内的相对范围，与 mapCropSelection 互逆。 */
export function cropAnnotationBox(source: number[], rect: number[], rotation = 0): CropBox | null {
  const [x, y, r, t] = source;
  const [l, b, right, top] = rect;
  if (
    x === undefined ||
    y === undefined ||
    r === undefined ||
    t === undefined ||
    l === undefined ||
    b === undefined ||
    right === undefined ||
    top === undefined ||
    !(x <= l && l < right && right <= r && y <= b && b < top && top <= t)
  )
    return null;
  const u = (l - x) / (r - x),
    v = (b - y) / (t - y),
    w = (right - x) / (r - x),
    h = (top - y) / (t - y);
  switch (rotation) {
    case 0:
      return { left: u, top: 1 - h, right: w, bottom: 1 - v };
    case 90:
      return { left: v, top: u, right: h, bottom: w };
    case 180:
      return { left: 1 - w, top: v, right: 1 - u, bottom: h };
    case 270:
      return { left: 1 - h, top: 1 - w, right: 1 - v, bottom: 1 - u };
    default:
      return null;
  }
}

/** 同栏相邻公式、被拆出的行内公式和它们重叠的正文，按原 PDF 连续裁剪。 */
export function formulaGroups(content: any[]) {
  const groups: { first: number; last: number; pageIndex: number; rect: Rect }[] = [];
  const boxes = content.map((block) => {
    const rows = block?.anchor?.pageRects;
    if (
      rows?.length !== 1 ||
      !["math", "paragraph"].includes(block.type) ||
      block.flowClass === "excluded" ||
      block.nextPart ||
      block.previousPart
    )
      return null;
    const row = rows[0];
    if (!Array.isArray(row) || row.length !== 5 || !row.every(Number.isFinite)) return null;
    const [page, l, b, r, t] = row;
    if (r <= l || t <= b) return null;
    const fragment =
      block.type === "paragraph" &&
      t - b < 40 &&
      /[=∈]/.test(block.content?.map((x: any) => x.text).join("") || "");
    return { page, l, b, r, t, math: block.type === "math", fragment };
  });
  for (let first = 0; first < boxes.length; first++) {
    const start = boxes[first];
    if (!start) continue;
    let { l, b, r, t } = start;
    let last = first;
    while (last + 1 < boxes.length) {
      const prev = boxes[last],
        next = boxes[last + 1];
      if (!prev || !next || next.page !== start.page || !(prev.math || next.math)) break;
      const overlap = Math.min(r, next.r) - Math.max(l, next.l);
      const vertical = Math.min(t, next.t) - Math.max(b, next.b);
      const formula = (prev.math || prev.fragment) && (next.math || next.fragment);
      if (overlap < (formula ? -4 : 1) || vertical < (formula ? (next.fragment ? -19 : -12) : 2))
        break;
      if (Math.max(t, next.t) - Math.min(b, next.b) > 260) break;
      l = Math.min(l, next.l);
      b = Math.min(b, next.b);
      r = Math.max(r, next.r);
      t = Math.max(t, next.t);
      last++;
    }
    if (last > first) {
      groups.push({ first, last, pageIndex: start.page, rect: [l - 1, b - 1, r + 1, t + 1] });
      first = last;
    }
  }
  return groups;
}
