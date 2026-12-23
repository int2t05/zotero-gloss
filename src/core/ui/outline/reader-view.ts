/**
 * 阅读器视图适配器（ReaderViewAdapter）。
 * 统一封装 PDF 与 Zotero 阅读模式（SDTView）的模式探测、几何换算、目标解析、
 * 留白缩放、视口保持、页码读取、滚轮透传与跳转定位。
 */
import type { Settings } from "../../config";
import type { AnchorRegion } from "../../outline";
import { findNormalizedQuoteRange, mergeClientRects } from "../../outline-geometry";
import { findSdtBlockForRect } from "../../outline-sdt-geometry";
import { getSdtView, isReadingModeEnabled, waive } from "../../reader-utils";
import { resolveFormulaFigure, showFormulaText } from "../sdt-formulas";
import { SdtOutlineNavPatch } from "../sdt-nav-patch";
import { ReadingLayout, revealReadingBlock } from "../sdt-reading";
import { ReadingRegions } from "../sdt-regions";
import { findDomRangeInElement, getPageCandidateBlocks, viewerBackground } from "./dom-helpers";
import type { Box, Geometry, SdtTarget, ViewMode } from "./types";

export interface ViewerOffset {
  ox: number;
  oy: number;
  sx: number;
  sy: number;
}

export interface OverlayBoxes {
  box: Box | null;
  focus: Box[];
  exact: boolean;
}

function regionKey(region: AnchorRegion): string {
  return `${region.pageIndex}|${region.isFigure ? "F" : "T"}|${region.box ? region.box.join(",") : ""}|${region.focus[0]?.join(",") || ""}|${region.text || region.query || ""}`;
}

export class ReaderViewAdapter {
  private _viewMode: ViewMode = "pdf";
  private _activeSdt: any = null;
  private _modeRev = 0;
  private _vo: ViewerOffset = { ox: 0, oy: 0, sx: 1, sy: 1 };
  private sdtTargetCache = new WeakMap<object, Map<string, SdtTarget>>();
  /** 已为脉络栏预留宽度的阅读器集合。 */
  private reserved = new Set<any>();
  private lastViewW = 0;
  private lastViewReader: any = null;
  private regions = new ReadingRegions();
  private readingLayout = new ReadingLayout();
  private sdtNavPatch = new SdtOutlineNavPatch();

  get viewMode(): ViewMode {
    return this._viewMode;
  }

  get activeSdt(): any {
    return this._activeSdt;
  }

  get modeRev(): number {
    return this._modeRev;
  }

  get vo(): ViewerOffset {
    return this._vo;
  }

  /** 清空阅读模式目标缓存（“重新定位重点”时使用）。 */
  clearTargetCache(): void {
    this.sdtTargetCache = new WeakMap();
  }

  /** 复位视口宽度记录（切换监听窗口时使用）。 */
  resetViewportTracking(): void {
    this.lastViewW = 0;
  }

  /** 同步阅读模式选区高亮标记与排版重塑。 */
  syncReadingSupport(reader: any, settings: Settings): void {
    this.regions.sync(reader, this._activeSdt);
    this.readingLayout.sync(
      waive(this._activeSdt?._iframeDocument),
      settings,
      reader,
      this._activeSdt?._structure,
    );
  }

  /** 同步阅读模式排版（仅 layout 阶段调用）。 */
  syncReadingLayout(reader: any, settings: Settings): void {
    this.readingLayout.sync(
      waive(this._activeSdt?._iframeDocument),
      settings,
      reader,
      this._activeSdt?._structure,
    );
  }

  /**
   * 探测 Zotero PDF 视图与阅读模式（SDTView）的切换；
   * 返回 true 表示模式或活跃 SDT 实例已变化。
   */
  syncViewMode(reader: any): boolean {
    const sdt = reader ? getSdtView(reader) : null;
    this.sdtNavPatch.sync(reader, sdt);
    const mark = reader?._iframeWindow?.document?.querySelector?.(
      ".gl-region-mark",
    ) as HTMLElement | null;
    const display = sdt ? "inline-flex" : "none";
    if (mark && mark.style.display !== display) mark.style.display = display;
    const nextMode: ViewMode = sdt ? "sdt" : "pdf";
    if (nextMode === this._viewMode && sdt === this._activeSdt) return false;
    this._viewMode = nextMode;
    this._activeSdt = sdt;
    this._modeRev++;
    this.lastViewW = 0;
    return true;
  }

  /** 计算当前活跃阅读器视图的主窗口几何，同时刷新坐标换算偏移 `vo`。 */
  geometry(reader: any): Geometry | null {
    if (!reader) return null;
    try {
      const frame: Element | undefined = reader._iframe;
      if (!frame || !(frame as HTMLElement).isConnected) return null;
      const R = frame.getBoundingClientRect();
      if (R.width < 80 || R.height < 80) return null;
      const pv = waive(waive(reader._internalReader)?._primaryView);
      const sdt = getSdtView(reader);
      if (sdt) {
        const inner: Element | undefined = sdt._iframe;
        const host: Element | null | undefined = inner?.parentElement;
        if (!inner || !host) return null;
        const I = inner.getBoundingClientRect();
        const H = host.getBoundingClientRect();
        if (I.width < 40 || I.height < 40) return null;
        const ox = R.left + I.left;
        const oy = R.top + I.top;
        const sw = waive(sdt._iframeWindow);
        const sx = I.width / Math.max(1, Number(sw?.innerWidth) || I.width);
        const sy = I.height / Math.max(1, Number(sw?.innerHeight) || I.height);
        const view: Box = { left: ox, top: oy, right: ox + I.width, bottom: oy + I.height };
        this._vo = { ox, oy, sx, sy };
        return {
          viewMode: "sdt",
          view,
          hostLeft: R.left + H.left,
          hostWidth: H.width,
          ox,
          oy,
          app: null,
          pv: pv || null,
          sdt,
        };
      }
      const inner: Element | undefined = pv?._iframe;
      const host: Element | null | undefined = inner?.parentElement;
      const app = waive(waive(pv?._iframeWindow)?.PDFViewerApplication);
      const viewer = waive(app?.pdfViewer);
      if (!inner || !host || !viewer?.pagesCount) return null;
      const I = inner.getBoundingClientRect();
      const H = host.getBoundingClientRect();
      const container = waive(viewer.container);
      const C = container.getBoundingClientRect();
      const ox = R.left + I.left;
      const oy = R.top + I.top;
      const view: Box = {
        left: ox + C.left,
        top: oy + C.top,
        right: ox + Math.min(C.right, I.width),
        bottom: oy + Math.min(C.bottom, I.height),
      };
      this._vo = { ox, oy, sx: 1, sy: 1 };
      return {
        viewMode: "pdf",
        view,
        hostLeft: R.left + H.left,
        hostWidth: H.width,
        ox,
        oy,
        app,
        pv,
        sdt: null,
      };
    } catch {
      return null;
    }
  }

  /** 生成影响高亮位置的廉价视口签名（滚动、缩放、布局与弹窗）。 */
  viewSignature(reader: any, popupSig: string): string {
    try {
      const f = (reader._iframe as Element).getBoundingClientRect();
      const sdt = getSdtView(reader);
      if (sdt) {
        const w = waive(sdt._iframeWindow);
        const d = waive(sdt._iframeDocument);
        if (!w || !d) return "";
        return `sdt|${this._modeRev}|${Math.round(w.scrollY)}|${Math.round(w.scrollX)}|${w.innerWidth}|${w.innerHeight}|${sdt.scale || 1}|${d.body?.scrollHeight || 0}|${Math.round(f.left)}|${Math.round(f.top)}|${Math.round(f.width)}|${popupSig}`;
      }
      const pv = waive(waive(reader._internalReader)._primaryView);
      const viewer = waive(waive(waive(pv._iframeWindow).PDFViewerApplication).pdfViewer);
      const c = waive(viewer.container);
      return `pdf|${this._modeRev}|${c.scrollTop}|${c.scrollLeft}|${c.clientWidth}|${c.clientHeight}|${viewer.currentScale}|${f.left}|${f.top}|${f.width}|${popupSig}`;
    } catch {
      return "";
    }
  }

  /** 获取当前活跃查看器窗口（已 unwaiveXrays，供事件监听绑定）。 */
  activeViewerWindow(reader: any): Window | null {
    try {
      const sdt = getSdtView(reader);
      const raw = sdt
        ? waive(sdt._iframeWindow)
        : waive(waive(waive(reader?._internalReader)?._primaryView)?._iframeWindow);
      return raw ? Components.utils.unwaiveXrays(raw) : null;
    } catch {
      return null;
    }
  }

  /**
   * 将 AnchorRegion 解析为阅读模式（SDTView）中的实时 DOM 目标：
   * Tier 1: 原生 PDFPositionMapper (`sdt.toDisplayedRange`)
   * Tier 2a: 结构树矩形重叠查找 (`findSdtBlockForRect`) -> `[data-ref-path]`
   * Tier 2b: 页内候选块归一化引文匹配
   * Tier 3: 页首元素回退 (`sdt._getPageStartElement`)
   */
  resolveSdtTarget(reader: any, sdt: any, region: AnchorRegion): SdtTarget | null {
    const key = regionKey(region);
    let cache = this.sdtTargetCache.get(sdt);
    if (!cache) {
      cache = new Map();
      this.sdtTargetCache.set(sdt, cache);
    }
    const hit = cache.get(key);
    if (
      hit &&
      ((hit.blockEl as HTMLElement | null)?.isConnected ||
        hit.focusRange?.startContainer?.isConnected)
    ) {
      return hit;
    }
    try {
      const irWin = waive(reader?._iframeWindow);
      const sdtDoc: Document | undefined = waive(sdt?._iframeDocument);
      if (!irWin || !sdtDoc) return null;

      const quote = region.query || region.text || "";
      let approximate: Element | null = null;
      const rects = region.focus.length ? region.focus : region.box ? [region.box] : [];
      if (rects.length && typeof sdt.toDisplayedRange === "function") {
        try {
          const range: Range | null = sdt.toDisplayedRange(
            Components.utils.cloneInto({ pageIndex: region.pageIndex, rects }, irWin),
          );
          if (range?.startContainer && (range.startContainer as Node).isConnected) {
            const sc: Node = range.startContainer;
            const startEl: Element | null = sc.nodeType === 1 ? (sc as Element) : sc.parentElement;
            if (region.isFigure) {
              const blockEl = startEl?.closest?.("figure, table, [data-ref-path]") || null;
              if (blockEl) {
                const res: SdtTarget = { blockEl, focusRange: null };
                cache.set(key, res);
                return res;
              }
            } else {
              const blockEl = startEl?.closest?.("[data-ref-path]") || startEl;
              if (!quote || findNormalizedQuoteRange(range.toString(), quote)) {
                const res: SdtTarget = { blockEl, focusRange: range, nativeRange: true };
                cache.set(key, res);
                return res;
              }
            }
          }
        } catch {
          // 回退到 Tier 2
        }
      }

      if (region.box && sdt._structure) {
        const refPath = findSdtBlockForRect(
          sdt._structure,
          region.pageIndex,
          region.box,
          !!region.isFigure,
        );
        if (refPath) {
          const el = sdtDoc.querySelector(`[data-ref-path="${refPath}"]`);
          if (el && (el as HTMLElement).isConnected) {
            const focusRange =
              !region.isFigure && quote ? findDomRangeInElement(sdtDoc, el, quote) : null;
            if (region.isFigure || focusRange || !quote) {
              const res: SdtTarget = { blockEl: el, focusRange };
              cache.set(key, res);
              return res;
            }
            approximate = el;
          }
        }
      }

      if (!region.ambiguous && !region.isFigure && quote) {
        const candidates = getPageCandidateBlocks(sdt, sdtDoc, region.pageIndex);
        for (const [index, block] of candidates.entries()) {
          const focusRange = findDomRangeInElement(
            sdtDoc,
            block,
            quote,
            candidates.slice(index + 1, index + 4),
          );
          if (focusRange) {
            const res: SdtTarget = { blockEl: block, focusRange };
            cache.set(key, res);
            return res;
          }
        }
      }

      if (approximate) {
        const res: SdtTarget = { blockEl: approximate, focusRange: null };
        cache.set(key, res);
        return res;
      }

      const pageEl: Element | null =
        typeof sdt._getPageStartElement === "function"
          ? sdt._getPageStartElement(region.pageIndex)
          : null;
      if (pageEl && (pageEl as HTMLElement).isConnected) {
        const res: SdtTarget = { blockEl: pageEl, focusRange: null, pageFallback: true };
        cache.set(key, res);
        return res;
      }
    } catch {
      // ignore SDT resolution errors
    }
    return null;
  }

  /** 将 AnchorRegion 映射为当前活动视图（PDF 或阅读模式）的主窗口叠加层坐标。 */
  resolveOverlayBoxes(reader: any, g: Geometry, region: AnchorRegion): OverlayBoxes {
    if (g.viewMode === "sdt" && g.sdt) {
      const target = this.resolveSdtTarget(reader, g.sdt, region);
      if (!target) return { box: null, focus: [], exact: false };
      const sx = this._vo.sx || 1;
      const sy = this._vo.sy || 1;
      let focus: Box[] = [];
      if (target.focusRange) {
        try {
          const raw = Array.from(target.focusRange.getClientRects() || []).map((r: DOMRect) => ({
            left: g.ox + r.left * sx,
            top: g.oy + r.top * sy,
            right: g.ox + r.right * sx,
            bottom: g.oy + r.bottom * sy,
          }));
          focus = mergeClientRects(raw);
        } catch {
          focus = [];
        }
      }
      let box: Box | null = null;
      if (target.blockEl) {
        try {
          const figure = resolveFormulaFigure(target.blockEl);
          const r = (figure || target.blockEl).getBoundingClientRect();
          if (r.width > 1 && r.height > 1) {
            box = {
              left: g.ox + r.left * sx,
              top: g.oy + r.top * sy,
              right: g.ox + r.right * sx,
              bottom: g.oy + r.bottom * sy,
            };
          }
        } catch {
          box = null;
        }
      }
      if (focus.length) {
        const base = box || focus[0];
        if (base) {
          box = focus.reduce(
            (acc, b) => ({
              left: Math.min(acc.left, b.left),
              top: Math.min(acc.top, b.top),
              right: Math.max(acc.right, b.right),
              bottom: Math.max(acc.bottom, b.bottom),
            }),
            { ...base },
          );
        }
      }
      return { box, focus, exact: !target.pageFallback };
    }
    const box = this.regionBox(g, region, region.box);
    const focus = region.focus
      .map((r) => this.regionBox(g, region, r))
      .filter((b): b is Box => !!b);
    return { box, focus, exact: !!region.box };
  }

  /** 将 PDF 坐标矩形换算为主窗口坐标矩形（对应页未排版时返回 null）。 */
  regionBox(g: Geometry, region: AnchorRegion, rect: number[] | null): Box | null {
    if (g.viewMode !== "pdf" || !g.app) return null;
    try {
      const page = waive(
        waive(g.app.pdfViewer)._pages?.[region.pageIndex] ??
          waive(g.app.pdfViewer).getPageView(region.pageIndex),
      );
      const div = waive(page.div);
      const D = div.getBoundingClientRect();
      if (!rect)
        return {
          left: g.ox + D.left,
          top: g.oy + D.top,
          right: g.ox + D.right,
          bottom: g.oy + D.bottom,
        };
      const vp = waive(page.viewport);
      const p1 = Array.from(waive(vp.convertToViewportPoint(rect[0], rect[1])) as number[]);
      const p2 = Array.from(waive(vp.convertToViewportPoint(rect[2], rect[3])) as number[]);
      const [x1, y1] = p1;
      const [x2, y2] = p2;
      if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) return null;
      return {
        left: g.ox + D.left + Math.min(x1, x2),
        top: g.oy + D.top + Math.min(y1, y2),
        right: g.ox + D.left + Math.max(x1, x2),
        bottom: g.oy + D.top + Math.max(y1, y2),
      };
    } catch {
      return null;
    }
  }

  /** 在当前阅读器视图（PDF 或阅读模式）中滚动跳转到目标区域。 */
  jumpTo(reader: any, region: AnchorRegion): boolean {
    const g = this.geometry(reader);
    if (!g) return false;
    try {
      if (g.viewMode === "sdt" && g.sdt) {
        const irWin = waive(reader._iframeWindow);
        const sdtWin = waive(g.sdt._iframeWindow);
        const target = this.resolveSdtTarget(reader, g.sdt, region);
        revealReadingBlock(target?.blockEl || null);
        showFormulaText(target?.blockEl || null);
        const rects = region.focus.length ? region.focus : region.box ? [region.box] : [];
        if (
          !region.isFigure &&
          rects.length &&
          typeof g.sdt.navigateToSelector === "function" &&
          target?.nativeRange
        ) {
          g.sdt.navigateToSelector(
            Components.utils.cloneInto({ pageIndex: region.pageIndex, rects }, irWin),
            Components.utils.cloneInto(
              { block: "center", behavior: "smooth", ifNeeded: false },
              irWin,
            ),
          );
        } else if (target?.focusRange) {
          const sc: Node = target.focusRange.startContainer;
          const focusEl = (sc?.nodeType === 1 ? sc : sc?.parentElement) as HTMLElement | null;
          if (focusEl && typeof focusEl.scrollIntoView === "function") {
            focusEl.scrollIntoView(
              Components.utils.cloneInto({ block: "center", behavior: "smooth" }, sdtWin),
            );
          } else if (
            target.blockEl &&
            typeof (target.blockEl as HTMLElement).scrollIntoView === "function"
          ) {
            (target.blockEl as HTMLElement).scrollIntoView(
              Components.utils.cloneInto({ block: "center", behavior: "smooth" }, sdtWin),
            );
          }
        } else if (
          target?.blockEl &&
          typeof (target.blockEl as HTMLElement).scrollIntoView === "function"
        ) {
          (target.blockEl as HTMLElement).scrollIntoView(
            Components.utils.cloneInto(
              { block: target.pageFallback ? "start" : "center", behavior: "smooth" },
              sdtWin,
            ),
          );
        } else if (typeof g.sdt.navigate === "function") {
          g.sdt.navigate(
            Components.utils.cloneInto({ pageIndex: region.pageIndex }, irWin),
            Components.utils.cloneInto({ behavior: "smooth" }, irWin),
          );
        }
      } else {
        const viewWin = waive(g.pv._iframeWindow);
        if (region.box && typeof g.pv.navigateToPosition === "function") {
          g.pv.navigateToPosition(
            Components.utils.cloneInto(
              { pageIndex: region.pageIndex, rects: [region.box] },
              viewWin,
            ),
            Components.utils.cloneInto({ block: "center" }, viewWin),
          );
        } else {
          waive(g.app.pdfViewer).scrollPageIntoView(
            Components.utils.cloneInto({ pageNumber: region.pageIndex + 1 }, viewWin),
          );
        }
      }
      return true;
    } catch (e) {
      Zotero.logError(e);
      return false;
    }
  }

  /**
   * 缩小（px > 0）或恢复（px = 0）当前阅读器活跃视图（PDF 或阅读模式）宽度，避免侧栏遮挡正文。
   * 注意：Zotero SDTView 在宿主 resize 时会同时写像素宽度到 `sdt._iframe` 与 `documentElement`，
   * 因此两侧须同步为 `host.clientWidth - px` 以保持正文居中。
   */
  reserve(reader: any, px: number, right = false): void {
    try {
      const pv = waive(waive(reader?._internalReader)?._primaryView);
      const sdt = getSdtView(reader);
      const pdfIframe = pv?._iframe as HTMLElement | undefined;
      const sdtIframe = sdt?._iframe as HTMLElement | undefined;
      const activeIframe = sdtIframe || pdfIframe;
      const inactiveIframe = sdtIframe ? pdfIframe : null;
      const host = activeIframe?.parentElement as HTMLElement | null | undefined;
      if (inactiveIframe) {
        if (inactiveIframe.style.marginInlineStart) inactiveIframe.style.marginInlineStart = "";
        if (inactiveIframe.style.width) inactiveIframe.style.width = "";
        if (inactiveIframe.style.flexShrink) inactiveIframe.style.flexShrink = "";
      }
      if (!activeIframe || !host) return;
      const reservePx = px > 0 ? Math.round(px) : 0;
      const want = reservePx > 0 ? `${reservePx}px` : "";
      const start = right ? "" : want;
      if (sdt && sdtIframe) {
        const hostW = Number(host.clientWidth) || 0;
        const dpr = Number(host.ownerDocument?.defaultView?.devicePixelRatio) || 1;
        const wantW =
          hostW > 0 ? `${Math.max(1, Math.floor((hostW - reservePx) * dpr) / dpr)}px` : "";
        const sdtRoot = waive(sdt._iframeDocument)?.documentElement as HTMLElement | undefined;
        let sdtChanged = false;
        if (sdtIframe.style.marginInlineStart !== start) {
          sdtIframe.style.marginInlineStart = start;
          sdtChanged = true;
        }
        const wantShrink = reservePx > 0 ? "0" : "";
        if (sdtIframe.style.flexShrink !== wantShrink) sdtIframe.style.flexShrink = wantShrink;
        if (wantW) {
          if (sdtIframe.style.width !== wantW) {
            sdtIframe.style.width = wantW;
            sdtChanged = true;
          }
          if (sdtRoot && sdtRoot.style.width !== wantW) {
            sdtRoot.style.width = wantW;
            sdtChanged = true;
          }
        }
        if (reservePx > 0) {
          const bg = viewerBackground(sdt, true);
          if (host.style.backgroundColor !== bg) host.style.backgroundColor = bg;
          this.reserved.add(reader);
        } else {
          if (host.style.backgroundColor) host.style.backgroundColor = "";
          this.reserved.delete(reader);
        }
        if (sdtChanged) {
          try {
            sdt._handleViewUpdate?.();
          } catch {
            // ignore during SDT init/teardown
          }
        }
        return;
      }
      if (reservePx > 0) {
        const wantW = `calc(100% - ${want})`;
        if (activeIframe.style.marginInlineStart !== start)
          activeIframe.style.marginInlineStart = start;
        if (activeIframe.style.width !== wantW) activeIframe.style.width = wantW;
        if (activeIframe.style.flexShrink !== "0") activeIframe.style.flexShrink = "0";
        const bg = viewerBackground(pv, false);
        if (host.style.backgroundColor !== bg) host.style.backgroundColor = bg;
        this.reserved.add(reader);
      } else {
        if (pdfIframe) {
          if (pdfIframe.style.marginInlineStart) pdfIframe.style.marginInlineStart = "";
          if (pdfIframe.style.width) pdfIframe.style.width = "";
          if (pdfIframe.style.flexShrink) pdfIframe.style.flexShrink = "";
        }
        if (host.style.backgroundColor) host.style.backgroundColor = "";
        this.reserved.delete(reader);
      }
    } catch (e) {
      Zotero.debug(`[Gloss] outline reserve: ${e}`);
    }
  }

  /** 恢复除 `except` 外所有曾被预留宽度的阅读器。 */
  releaseAll(except?: any): void {
    for (const r of [...this.reserved]) if (r !== except) this.reserve(r, 0);
  }

  /** 阅读区域宽度变化时按比例缩放固定 zoom 的 PDF，保持垂直中心点与水平居中。 */
  keepViewport(reader: any): void {
    if (isReadingModeEnabled(reader)) return;
    try {
      const pv = waive(waive(reader?._internalReader)?._primaryView);
      const viewer = waive(waive(waive(pv?._iframeWindow)?.PDFViewerApplication)?.pdfViewer);
      if (!viewer?.pagesCount) return;
      const c = waive(viewer.container);
      const w = c.clientWidth;
      if (!w) return;
      if (this.lastViewReader !== reader || !this.lastViewW) {
        this.lastViewReader = reader;
        this.lastViewW = w;
        return;
      }
      if (Math.abs(w - this.lastViewW) < 2) return;
      const ratio = w / this.lastViewW;
      this.lastViewW = w;
      const preset = String(viewer.currentScaleValue);
      if (preset === "page-width" || preset === "page-fit" || preset === "auto") return;
      const cur = Number(viewer.currentScale) || 1;
      const page = waive(viewer.getPageView(viewer.currentPageNumber - 1));
      const widthAt1 = (Number(page?.width) || 0) / cur;
      if (!widthAt1) return;
      const fit = (w - 40) / widthAt1;
      const next = Math.max(0.25, Math.min(fit, cur * ratio, 8));
      if (Math.abs(next - cur) < 0.004) return;
      const cy = c.scrollTop + c.clientHeight / 2;
      let anchor: { idx: number; y: number } | null = null;
      for (let i = 0; i < viewer.pagesCount; i++) {
        const div = waive(waive(viewer.getPageView(i)).div);
        if (cy >= div.offsetTop && cy < div.offsetTop + div.offsetHeight) {
          const pt = Array.from(
            waive(
              waive(waive(viewer.getPageView(i)).viewport).convertToPdfPoint(0, cy - div.offsetTop),
            ) as number[],
          );
          const y = pt[1];
          if (y !== undefined) anchor = { idx: i, y };
          break;
        }
      }
      viewer.currentScale = next;
      if (anchor) {
        const pv2 = waive(viewer.getPageView(anchor.idx));
        const vy = Array.from(
          waive(waive(pv2.viewport).convertToViewportPoint(0, anchor.y)) as number[],
        )[1];
        c.scrollTop = waive(pv2.div).offsetTop + vy - c.clientHeight / 2;
      }
      c.scrollLeft = Math.max(0, (c.scrollWidth - c.clientWidth) / 2);
    } catch (e) {
      Zotero.debug(`[Gloss] keepViewport: ${e}`);
    }
  }

  /** 读取当前可见页码（1-indexed），失败返回 -1。 */
  currentPageNumber(reader: any): number {
    try {
      const sdt = getSdtView(reader);
      if (sdt && typeof sdt._getVisiblePageIndex === "function") {
        const idx = sdt._getVisiblePageIndex();
        return typeof idx === "number" && idx >= 0 ? idx + 1 : -1;
      }
      const viewer = waive(
        waive(waive(waive(reader._internalReader)._primaryView)._iframeWindow).PDFViewerApplication
          .pdfViewer,
      );
      return Number(viewer.currentPageNumber) || -1;
    } catch {
      return -1;
    }
  }

  /** 同步读取指定页码的显示标签，失败时回退到 1-indexed 页码字符串。 */
  pageLabel(reader: any, pageIndex: number): string {
    try {
      const viewer = waive(
        waive(waive(waive(reader?._internalReader)?._primaryView)?._iframeWindow)
          ?.PDFViewerApplication?.pdfViewer,
      );
      const label = waive(
        viewer?._pages?.[pageIndex] ?? viewer?.getPageView?.(pageIndex),
      )?.pageLabel;
      if (label) return String(label);
    } catch {
      // fall back to 1-based page number
    }
    return String(pageIndex + 1);
  }

  /** 将脉络栏无法继续滚动时的滚轮事件透传给当前活跃查看器。 */
  scrollWheel(reader: any, e: WheelEvent): void {
    try {
      const sdt = getSdtView(reader);
      if (sdt) {
        const sw = waive(sdt._iframeWindow);
        if (!sw) return;
        const line = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? sw.innerHeight : 1;
        sw.scrollBy(e.deltaX * line, e.deltaY * line);
        return;
      }
      const pv = waive(waive(reader?._internalReader)?._primaryView);
      const container = waive(
        waive(waive(pv?._iframeWindow)?.PDFViewerApplication)?.pdfViewer?.container,
      );
      const line = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? container.clientHeight : 1;
      container.scrollBy(e.deltaX * line, e.deltaY * line);
    } catch {
      // reader gone
    }
  }

  destroy(): void {
    this.regions.destroy();
    this.readingLayout.destroy();
    this.sdtNavPatch.destroy();
    this.releaseAll();
  }
}
