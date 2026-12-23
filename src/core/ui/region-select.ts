import type { Selection } from "../quick";
import { resolveSdtSource } from "./sdt-formulas";
/**
 * "框图" mode: a crosshair overlay over the reader; the user drags a box and we
 * convert it either to a PDF page index + user-space rect or a Reading Mode SDT viewport box.
 */
import { mapCropSelection } from "../outline-sdt-geometry";
import { getCurrentPageIndex, getPdfApp, getPrimaryView, getSdtView, waive } from "../reader-utils";
import { h } from "./dom";

export interface SelectedRegion {
  mode: "pdf" | "sdt";
  selection?: Selection;
  passages?: Selection[];
  pageIndex: number;
  /** PDF user-space rect [x1, y1, x2, y2], empty when free-form SDT capture has no single PDF box. */
  rect: number[];
  /** Box in main-window coordinates (for positioning the result card / drawSnapshot fallback). */
  screen: { left: number; top: number; right: number; bottom: number };
  /** Selection box in SDT iframe CSS viewport coordinates (only when mode === "sdt"). */
  sdtBox?: { x: number; y: number; width: number; height: number };
}

let active: (() => void) | null = null;

export function cancelRegionSelect(): void {
  active?.();
}

export async function selectRegion(
  win: any,
  reader: any,
  annotate = false,
): Promise<SelectedRegion | null> {
  cancelRegionSelect();
  const sdt = getSdtView(reader);
  const app = sdt ? null : await getPdfApp(reader);
  const readerFrame: Element | undefined = reader._iframe;
  if (!readerFrame) throw new Error("找不到阅读器窗口");
  const doc: Document = win.document;
  const rfr = readerFrame.getBoundingClientRect();
  let rr = rfr;
  if (sdt?._iframe) {
    try {
      const ir = (sdt._iframe as Element).getBoundingClientRect();
      if (ir.width > 40 && ir.height > 40) {
        rr = new win.DOMRect(rfr.left + ir.left, rfr.top + ir.top, ir.width, ir.height);
      }
    } catch {
      rr = rfr;
    }
  }

  return new Promise((resolve) => {
    const overlay = h(doc, "div", {
      style: `position:fixed;left:${rr.left}px;top:${rr.top}px;width:${rr.width}px;height:${rr.height}px;z-index:2147483100;cursor:crosshair;background:rgba(20,20,40,.12);`,
    });
    const hint = h(doc, "div", {
      text: annotate
        ? "框选正文高亮，图表或公式保存局部图片 · Esc 取消"
        : "拖动鼠标框选要提问的区域 · Esc 取消",
      style:
        "position:absolute;left:50%;top:12px;transform:translateX(-50%);background:var(--accent-blue,AccentColor,#2563eb);color:#fff;padding:4px 12px;border-radius:14px;font:message-box;font-size:12.5px;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,.25);",
    });
    const box = h(doc, "div", {
      style:
        "position:absolute;border:2px solid var(--accent-blue,AccentColor,#2563eb);background:color-mix(in srgb,var(--accent-blue,AccentColor,#2563eb) 15%,transparent);display:none;pointer-events:none;",
    });
    overlay.append(hint, box);
    doc.documentElement.appendChild(overlay);

    let start: { x: number; y: number } | null = null;
    const finish = (result: SelectedRegion | null) => {
      if (!overlay.isConnected) return;
      overlay.remove();
      win.removeEventListener("keydown", onKey, true);
      active = null;
      resolve(result);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      }
    };
    active = () => finish(null);
    win.addEventListener("keydown", onKey, true);

    overlay.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0) return finish(null);
      overlay.setPointerCapture(e.pointerId);
      start = { x: e.clientX, y: e.clientY };
      box.style.display = "block";
    });
    overlay.addEventListener("pointercancel", () => finish(null));
    overlay.addEventListener("pointermove", (e: PointerEvent) => {
      if (!start) return;
      const l = Math.min(start.x, e.clientX) - rr.left;
      const t = Math.min(start.y, e.clientY) - rr.top;
      Object.assign(box.style, {
        left: `${l}px`,
        top: `${t}px`,
        width: `${Math.abs(e.clientX - start.x)}px`,
        height: `${Math.abs(e.clientY - start.y)}px`,
      });
    });
    overlay.addEventListener("pointerup", (e: PointerEvent) => {
      if (!start) return finish(null);
      const s = start;
      const x1 = Math.min(s.x, e.clientX);
      const y1 = Math.min(s.y, e.clientY);
      const x2 = Math.max(s.x, e.clientX);
      const y2 = Math.max(s.y, e.clientY);
      if (x2 - x1 < 8 || y2 - y1 < 8) return finish(null);
      try {
        if (sdt) {
          finish(mapToSdt(reader, sdt, rfr, { x1, y1, x2, y2 }));
        } else {
          finish(mapToPdf(reader, app, rfr, { x1, y1, x2, y2 }));
        }
      } catch (err) {
        Zotero.logError(err);
        finish(null);
      }
    });
  });
}

/** 按完整词切分连续片段。禁止把重排后位于框外的文字夹进原 PDF 高亮。 */
function textInsideBox(
  view: any,
  doc: Document,
  left: number,
  top: number,
  right: number,
  bottom: number,
): Selection[] {
  if (!view.getAnnotationFromRange) return [];
  const overlaps = (el: Element) => {
    const r = el.getBoundingClientRect();
    return (
      r.width && r.height && r.bottom > top && r.top < bottom && r.left < right && r.right > left
    );
  };
  if (
    Array.from(doc.querySelectorAll("#sdt-content figure img, #sdt-content table")).some(overlaps)
  )
    return [];
  const runs: Range[][] = [];
  for (const block of doc.querySelectorAll(
    "#sdt-content > :is(p,h1,h2,h3,h4,h5,h6,ol,ul,blockquote)[data-ref-path]",
  )) {
    if (!overlaps(block)) continue;
    const walker = doc.createTreeWalker(block, 4);
    const word = doc.createRange();
    let run: Range[] | undefined;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const m of (node.textContent || "").matchAll(/[\u3400-\u9fff]|[^\s\u3400-\u9fff]+/gu)) {
        if (m.index === undefined) continue;
        word.setStart(node, m.index);
        word.setEnd(node, m.index + m[0].length);
        const r = word.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const cx = (r.left + r.right) / 2;
        const y = (r.top + r.bottom) / 2;
        if (cx < left || cx > right || y < top || y > bottom) {
          run = undefined;
          continue;
        }
        if (!run) {
          run = [];
          runs.push(run);
        }
        run.push(word.cloneRange());
      }
    }
  }
  const passages: Selection[] = [];
  for (const run of runs) {
    // 只在原生映射报告跨页时按完整词切开。任一片段无法核实就放弃整次写入。
    const map = (start: number, end: number) => {
      const startRange = run[start];
      const endRange = run[end];
      if (!startRange || !endRange) return null;
      const range = startRange.cloneRange();
      range.setEnd(endRange.endContainer, endRange.endOffset);
      return view.getAnnotationFromRange(range, "highlight");
    };
    for (let start = 0; start < run.length; ) {
      let end = run.length - 1;
      let a = map(start, end);
      if (a?.position?.nextPageRects?.length) {
        let lo = start,
          hi = end;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          const pos = map(start, mid)?.position;
          if (pos?.rects?.length && !pos.nextPageRects?.length) lo = mid;
          else hi = mid - 1;
        }
        end = lo;
        a = map(start, end);
      }
      if (
        !Number.isInteger(a?.position?.pageIndex) ||
        a.position.pageIndex < 0 ||
        !a.position.rects?.length ||
        a.position.nextPageRects?.length ||
        !a.text?.trim()
      )
        return [];
      passages.push(
        JSON.parse(
          JSON.stringify({
            text: a.text,
            position: a.position,
            pageLabel: a.pageLabel,
            sortIndex: a.sortIndex,
          }),
        ),
      );
      start = end + 1;
    }
  }
  return passages;
}

function mapToSdt(
  reader: any,
  sdt: any,
  rr: DOMRect,
  b: { x1: number; y1: number; x2: number; y2: number },
): SelectedRegion | null {
  const inner = sdt._iframe as Element | undefined;
  const sdtWin = waive(sdt._iframeWindow);
  const sdtDoc = waive(sdt._iframeDocument) as Document | undefined;
  if (!inner || !sdtWin || !sdtDoc) return null;
  const ir = inner.getBoundingClientRect();
  const ox = rr.left + ir.left;
  const oy = rr.top + ir.top;
  const sx1 = Math.max(ox, Math.min(ox + ir.width, b.x1));
  const sy1 = Math.max(oy, Math.min(oy + ir.height, b.y1));
  const sx2 = Math.max(ox, Math.min(ox + ir.width, b.x2));
  const sy2 = Math.max(oy, Math.min(oy + ir.height, b.y2));
  if (sx2 - sx1 < 8 || sy2 - sy1 < 8) return null;

  const scaleX = (Number(sdtWin.innerWidth) || ir.width) / Math.max(1, ir.width);
  const scaleY = (Number(sdtWin.innerHeight) || ir.height) / Math.max(1, ir.height);
  const vx1 = (sx1 - ox) * scaleX;
  const vy1 = (sy1 - oy) * scaleY;
  const vx2 = (sx2 - ox) * scaleX;
  const vy2 = (sy2 - oy) * scaleY;

  let pageIndex: number | null = null;
  let rect: number[] = [];

  try {
    const cx = (vx1 + vx2) / 2;
    const cy = (vy1 + vy2) / 2;
    const stack = Array.from(sdtDoc.elementsFromPoint?.(cx, cy) || []) as Element[];
    let picked: Element | null = null;
    for (const el of stack) {
      const media = el.closest?.(
        "figure.gloss-formula, figure[data-ref-path], table[data-ref-path]",
      );
      if (media) {
        picked = media;
        break;
      }
      if (!picked) {
        const blk = el.closest?.("[data-ref-path]");
        if (blk) picked = blk;
      }
    }
    const refPath = picked?.getAttribute?.("data-ref-path") || "";
    const combined = resolveSdtSource(picked);
    const source = combined || resolveSdtSource(picked, sdt._structure, refPath);
    if (source && picked) {
      pageIndex = source.pageIndex;
      if (combined) {
        const image = picked.querySelector("img:not([hidden])");
        if (image) {
          rect = mapCropSelection(
            source.rect,
            image.getBoundingClientRect(),
            { left: vx1, top: vy1, right: vx2, bottom: vy2 },
            sdt._structure.catalog.pages[pageIndex]?.rotation,
          );
        }
      } else {
        const pages = picked.querySelectorAll(".sdt-source-crop-page");
        const image = pages.length === 1 ? pages[0]?.querySelector("img") : null;
        const page = sdt._structure.catalog?.pages?.[pageIndex];
        if (image && page?.viewRect) {
          const [x1, y1, x2, y2] = page.viewRect as number[];
          const [l, b, r, t] = source.rect;
          if (
            x1 !== undefined &&
            y1 !== undefined &&
            x2 !== undefined &&
            y2 !== undefined &&
            l !== undefined &&
            b !== undefined &&
            r !== undefined &&
            t !== undefined
          ) {
            rect = mapCropSelection(
              [Math.max(x1, l), Math.max(y1, b), Math.min(x2, r), Math.min(y2, t)],
              image.getBoundingClientRect(),
              { left: vx1, top: vy1, right: vx2, bottom: vy2 },
              page.rotation,
            );
          }
        }
      }
    }
  } catch {
    // ignore metadata probe failure
  }

  if (pageIndex === null) {
    try {
      const idx =
        typeof sdt._getVisiblePageIndex === "function" ? sdt._getVisiblePageIndex() : null;
      if (typeof idx === "number" && idx >= 0) pageIndex = idx;
    } catch {
      // ignore
    }
  }
  if (pageIndex === null) pageIndex = getCurrentPageIndex(reader) ?? 0;

  let passages: Selection[] = [];
  if (!rect.length) {
    try {
      passages = textInsideBox(sdt, sdtDoc, vx1, vy1, vx2, vy2);
    } catch {
      /* 保留自由框选提问 */
    }
  }
  const region: SelectedRegion = {
    mode: "sdt",
    passages,
    pageIndex: passages[0]?.position?.pageIndex ?? pageIndex,
    rect,
    screen: { left: sx1, top: sy1, right: sx2, bottom: sy2 },
    sdtBox: { x: vx1, y: vy1, width: vx2 - vx1, height: vy2 - vy1 },
  };
  if (passages.length === 1 && passages[0]) region.selection = passages[0];
  return region;
}

function mapToPdf(
  reader: any,
  app: any,
  rr: DOMRect,
  b: { x1: number; y1: number; x2: number; y2: number },
): SelectedRegion | null {
  const view = getPrimaryView(reader);
  if (!view?._iframe) return null;
  const inner: Element = view._iframe;
  const ir = inner.getBoundingClientRect(); // in reader-document coordinates
  const ox = rr.left + ir.left;
  const oy = rr.top + ir.top;
  // box in viewer-iframe coordinates
  const vx1 = b.x1 - ox;
  const vy1 = b.y1 - oy;
  const vx2 = b.x2 - ox;
  const vy2 = b.y2 - oy;
  const viewer = waive(app.pdfViewer);
  const n: number = viewer.pagesCount;
  let best: { idx: number; area: number; div: DOMRect } | null = null;
  for (let i = 0; i < n; i++) {
    const pv = waive(viewer.getPageView(i));
    const d = waive(pv.div).getBoundingClientRect();
    const w = Math.min(vx2, d.right) - Math.max(vx1, d.left);
    const hgt = Math.min(vy2, d.bottom) - Math.max(vy1, d.top);
    if (w > 0 && hgt > 0 && (!best || w * hgt > best.area))
      best = { idx: i, area: w * hgt, div: d };
  }
  if (!best) return null;
  const pv = waive(viewer.getPageView(best.idx));
  const vp = waive(pv.viewport);
  const d = best.div;
  const clampX = (x: number) => Math.max(0, Math.min(d.width, x - d.left));
  const clampY = (y: number) => Math.max(0, Math.min(d.height, y - d.top));
  const p1 = Array.from(vp.convertToPdfPoint(clampX(vx1), clampY(vy1)) as number[]);
  const p2 = Array.from(vp.convertToPdfPoint(clampX(vx2), clampY(vy2)) as number[]);
  const [p1x, p1y] = p1;
  const [p2x, p2y] = p2;
  if (p1x === undefined || p1y === undefined || p2x === undefined || p2y === undefined) return null;
  const rect = [Math.min(p1x, p2x), Math.min(p1y, p2y), Math.max(p1x, p2x), Math.max(p1y, p2y)].map(
    (v) => Math.round(v * 1000) / 1000,
  );
  return {
    mode: "pdf",
    pageIndex: best.idx,
    rect,
    screen: { left: b.x1, top: b.y1, right: b.x2, bottom: b.y2 },
  };
}
