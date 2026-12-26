/**
 * 文章脉络点击跳转至 Zotero 原生阅读模式（SDT）时的最小结构树反查与页范围解析。
 * 纯函数模块，无 Zotero 运行时依赖，供单测直接以 .ts 扩展名加载。
 */
// .ts extension: this module is also loaded directly by node --test
import { normalizeRect } from "../pdf/text.ts";
import type { Rect } from "./outline-geometry.ts";

export interface SdtPageCatalogEntry {
  contentRange?: unknown;
}

export interface SdtNode {
  type?: string;
  image?: unknown;
  sourceCrop?: unknown;
  caption?: unknown;
  anchor?: { pageRects?: unknown };
  pageRects?: unknown;
  content?: unknown;
}

export interface SdtStructure {
  catalog?: {
    pages?:
      | readonly (SdtPageCatalogEntry | null | undefined)[]
      | Record<number, SdtPageCatalogEntry | null | undefined>;
  };
  content?: readonly unknown[];
}

/** 将 SDT `catalog.pages[pageIndex].contentRange` 裁剪到有效的根内容索引区间。 */
function resolvePageContentRange(
  structure: SdtStructure | null | undefined,
  pageIndex: number,
  contentLength: number,
): [number, number] {
  const range = structure?.catalog?.pages?.[pageIndex]?.contentRange;
  if (Array.isArray(range) && range.length >= 2) {
    const r0: unknown = range[0];
    const r1: unknown = range[1];
    const s = Array.isArray(r0) ? Number(r0[0]) : Number(r0);
    const e = Array.isArray(r1) ? Number(r1[0]) : Number(r1);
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

function isMediaSdtNode(node: SdtNode): boolean {
  const type = typeof node.type === "string" ? node.type : "";
  if (/^(figure|image|table|crop|math|diagram|equation)$/i.test(type)) return true;
  return !!(node.image || node.sourceCrop || node.caption);
}

/**
 * Find the best matching `data-ref-path` inside Zotero's SDT tree for a PDF rect on `pageIndex`.
 * Scopes traversal to `catalog.pages[pageIndex].contentRange` when available.
 */
export function findSdtBlockForRect(
  structure: SdtStructure | null | undefined,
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

  const visit = (node: unknown, path: string, depth: number) => {
    if (!node || typeof node !== "object") return;
    const sdtNode = node as SdtNode;
    const pageRects = sdtNode.anchor?.pageRects ?? sdtNode.pageRects;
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
        const mediaBonus = preferMedia && isMediaSdtNode(sdtNode) ? 1.5 : 0;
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
    if (Array.isArray(sdtNode.content)) {
      for (let i = 0; i < sdtNode.content.length; i++) {
        visit(sdtNode.content[i], `${path}.${i}`, depth + 1);
      }
    }
  };

  for (let i = startIdx; i <= endIdx; i++) {
    visit(content[i], String(i), 0);
  }
  return bestPath;
}

export function readingPageSpan(range: unknown): [number, number] | null {
  if (!Array.isArray(range) || range.length !== 2) return null;
  const [a, b] = range as [unknown, unknown];
  const first: unknown = Array.isArray(a) ? a[0] : a;
  const last: unknown = Array.isArray(b)
    ? typeof b[0] === "number"
      ? b[0] - (b.length === 1 ? 1 : 0)
      : NaN
    : b;
  if (
    typeof first !== "number" ||
    typeof last !== "number" ||
    !Number.isInteger(first) ||
    !Number.isInteger(last) ||
    last < first ||
    JSON.stringify(a) === JSON.stringify(b)
  )
    return null;
  return [first, last];
}
