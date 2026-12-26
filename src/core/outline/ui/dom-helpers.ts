/**
 * 文章脉络侧栏的 DOM 辅助函数：弹窗挖洞遮罩、查看器背景探测与 SDT 文本范围定位。
 */
import { findNormalizedQuoteRange } from "../outline-geometry";
import { readingPageSpan } from "../sdt-jump";
import { waive } from "../../platform/reader-utils";
import { buildEvenOddHolePath } from "./geometry-helpers";
import type { Box, OutlinePrimaryView, OutlineSdtView } from "./types";

/** 在覆盖层元素上挖去阅读器弹窗重叠区域，使弹窗可见且点击可穿透。 */
export function cutHoles(el: HTMLElement, boxes: Box[]): void {
  const r = el.getBoundingClientRect();
  const d = buildEvenOddHolePath(r, boxes, 6);
  if (!d) {
    if (el.style.clipPath) el.style.clipPath = "";
    return;
  }
  el.style.clipPath = `path(evenodd, "${d}")`;
}

/** 读取当前查看器（pdf.js 或阅读模式 SDTView）的背景色，用于侧栏留白条带着色。 */
export function viewerBackground(
  view: OutlinePrimaryView | OutlineSdtView | null | undefined,
  isSdt = false,
): string {
  try {
    const win = waive<Window | null | undefined>(view?._iframeWindow);
    const doc = waive<Document | null | undefined>(win?.document);
    if (!win || !doc) return "";
    const candidates = isSdt
      ? [doc.getElementById("sdt-content"), doc.body, doc.documentElement]
      : [
          doc.getElementById("viewerContainer"),
          doc.getElementById("mainContainer"),
          doc.body,
          doc.documentElement,
        ];
    for (const el of candidates) {
      if (!el) continue;
      const bg = win.getComputedStyle(el).backgroundColor;
      if (bg && bg !== "transparent" && !/rgba\(.*,\s*0\)$/.test(bg)) return bg;
    }
  } catch {
    // ignore cross-frame read errors
  }
  return "";
}

/** 通过目录 contentRange 收集覆盖指定页码的候选 SDT 块。 */
export function getPageCandidateBlocks(
  sdt: OutlineSdtView | null | undefined,
  sdtDoc: Document,
  pageIndex: number,
): Element[] {
  const range = sdt?._structure?.catalog?.pages?.[pageIndex]?.contentRange;
  const span = readingPageSpan(range);
  if (!span) return [];
  const blocks: Element[] = [];
  for (let i = span[0]; i <= span[1]; i++) {
    const el = sdtDoc.querySelector('#sdt-content > [data-ref-path="' + i + '"]');
    if (el && !el.matches("figure.sdt-source-crop")) blocks.push(el);
  }
  return blocks;
}

/** 连续段落在阅读模式下可能被拆成多个块，按同一条引文创建一个范围。 */
export function findDomRangeInElement(
  doc: Document,
  root: Element,
  quote: string,
  adjacent: Element[] = [],
): Range | null {
  const blocks = [root];
  for (const el of adjacent) {
    if (!root.matches("p") || !el.matches("p") || blocks.at(-1)?.nextElementSibling !== el) break;
    blocks.push(el);
  }
  const span = findNormalizedQuoteRange(blocks.map((b) => b.textContent).join(""), quote);
  if (!span || span[0] >= (root.textContent?.length || 0)) return null;
  const range = doc.createRange();
  let offset = 0;
  for (const block of blocks) {
    const walker = doc.createTreeWalker(block, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const end = offset + (node.textContent?.length || 0);
      if (offset <= span[0] && span[0] < end) range.setStart(node, span[0] - offset);
      if (end >= span[1]) {
        range.setEnd(node, span[1] - offset);
        return range;
      }
      offset = end;
    }
  }
  return null;
}
