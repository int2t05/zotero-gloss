/**
 * "框图" mode: a crosshair overlay over the PDF reader; the user drags a box and we
 * convert it to a PDF page index + user-space rect.
 */
import { getPdfApp, getPrimaryView, getSdtView, waive } from "../platform/reader-utils";
import { h } from "../platform/ui/dom";

export interface SelectedRegion {
  pageIndex: number;
  /** PDF user-space rect [x1, y1, x2, y2]. */
  rect: number[];
  /** Box in main-window coordinates (for positioning the result card). */
  screen: { left: number; top: number; right: number; bottom: number };
}

let active: (() => void) | null = null;

export function cancelRegionSelect(): void {
  active?.();
}

export async function selectRegion(
  win: ZoteroMainWindow,
  reader: ZoteroReader,
): Promise<SelectedRegion | null> {
  cancelRegionSelect();
  if (getSdtView(reader)) {
    throw new Error("框选提问仅支持 PDF 原版视图，请先切回 PDF 视图");
  }
  const app = await getPdfApp(reader);
  const readerFrame = reader._iframe;
  if (!readerFrame) throw new Error("找不到阅读器窗口");
  const doc: Document = win.document;
  const rr = readerFrame.getBoundingClientRect();

  return new Promise((resolve) => {
    const overlay = h(doc, "div", {
      style: `position:fixed;left:${rr.left}px;top:${rr.top}px;width:${rr.width}px;height:${rr.height}px;z-index:2147483100;cursor:crosshair;background:rgba(20,20,40,.12);`,
    });
    const hint = h(doc, "div", {
      text: "拖动鼠标框选要提问的区域 · Esc 取消",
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
        finish(mapToPdf(reader, app, rr, { x1, y1, x2, y2 }));
      } catch (err) {
        Zotero.logError(err);
        finish(null);
      }
    });
  });
}

function mapToPdf(
  reader: ZoteroReader,
  app: ZoteroPdfApp,
  rr: DOMRect,
  b: { x1: number; y1: number; x2: number; y2: number },
): SelectedRegion | null {
  const view = getPrimaryView(reader) as ZoteroReaderPrimaryView | null;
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
  const viewer = waive<ZoteroPdfApp["pdfViewer"]>(app.pdfViewer);
  if (!viewer?.pagesCount || !viewer.getPageView) return null;
  const n = viewer.pagesCount;
  let best: { idx: number; area: number; div: DOMRect } | null = null;
  for (let i = 0; i < n; i++) {
    const pv = waive<ZoteroPdfPageView | undefined>(viewer.getPageView(i));
    const div = pv?.div ? waive<HTMLElement>(pv.div) : null;
    if (!div) continue;
    const d = div.getBoundingClientRect();
    const w = Math.min(vx2, d.right) - Math.max(vx1, d.left);
    const hgt = Math.min(vy2, d.bottom) - Math.max(vy1, d.top);
    if (w > 0 && hgt > 0 && (!best || w * hgt > best.area))
      best = { idx: i, area: w * hgt, div: d };
  }
  if (!best) return null;
  const pv = waive<ZoteroPdfPageView | undefined>(viewer.getPageView(best.idx));
  const vp = pv?.viewport ? waive<ZoteroPdfPageView["viewport"]>(pv.viewport) : undefined;
  if (!vp?.convertToPdfPoint) return null;
  const d = best.div;
  const clampX = (x: number) => Math.max(0, Math.min(d.width, x - d.left));
  const clampY = (y: number) => Math.max(0, Math.min(d.height, y - d.top));
  const p1 = Array.from(vp.convertToPdfPoint(clampX(vx1), clampY(vy1)));
  const p2 = Array.from(vp.convertToPdfPoint(clampX(vx2), clampY(vy2)));
  const [p1x, p1y] = p1;
  const [p2x, p2y] = p2;
  if (p1x === undefined || p1y === undefined || p2x === undefined || p2y === undefined) return null;
  const rect = [Math.min(p1x, p2x), Math.min(p1y, p2y), Math.max(p1x, p2x), Math.max(p1y, p2y)].map(
    (v) => Math.round(v * 1000) / 1000,
  );
  return {
    pageIndex: best.idx,
    rect,
    screen: { left: b.x1, top: b.y1, right: b.x2, bottom: b.y2 },
  };
}
