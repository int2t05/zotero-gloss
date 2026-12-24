import { resolveSdtSource } from "./sdt-formulas";
/**
 * Zotero 阅读模式（SDTView）图片/图表全屏高清灯箱（Lightbox）。
 *
 * 解决阅读模式下图表窄小看不清、无法全屏放大的问题：
 * - 双击任意图片/图表，或点击悬停在图表右上角的「⤢ 全屏」按钮，打开全屏灯箱；
 * - 优先通过 `resolveSdtSource` 反查原版 PDF 矢量区域并用 `renderRegion` 渲染超清大图，
 *   放大查看细节依然锐利；
 * - 支持滚轮缩放、鼠标拖拽平移、双击复位，以及「↗ 原版PDF看此图」一键切回原版 PDF 定位。
 */
import {
  getPrimaryView,
  getSdtView,
  getViewerWindow,
  isReadingModeEnabled,
  toggleReadingMode,
  waive,
} from "../reader-utils";
import { renderRegion } from "../vision";
import { clamp, ensureStylesheet, h } from "./dom";
import { makeSvgEl } from "./outline-svg";

interface HoveredFigure {
  reader: any;
  sdt: any;
  img: HTMLImageElement | null;
  figureEl: Element;
  refPath: string;
}

function svgIcon(doc: Document, paths: string[], size = 14): SVGSVGElement {
  const svg = makeSvgEl(doc, "svg", {
    width: String(size),
    height: String(size),
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.5",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  }) as SVGSVGElement;
  for (const d of paths) svg.append(makeSvgEl(doc, "path", { d }));
  return svg;
}

export class SdtLightbox {
  private win: any;
  private doc: Document;
  private overlay: HTMLElement;
  private stage: HTMLElement;
  private imgEl: HTMLImageElement;
  private zoomLabel: HTMLElement;
  private pdfBtn: HTMLButtonElement;
  private pdfSep: HTMLElement;
  private hoverBar: HTMLElement;
  private hoverTimer: any = null;
  private hovered: HoveredFigure | null = null;
  private activeTarget: HoveredFigure | null = null;
  private openToken = 0;

  // 灯箱缩放与平移状态
  private scale = 1;
  private tx = 0;
  private ty = 0;
  private dragging = false;
  private didDrag = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragBaseX = 0;
  private dragBaseY = 0;

  // 当前绑定的 SDTView 窗口
  private boundWin: Window | null = null;
  private boundReader: any = null;
  private boundSdt: any = null;
  private boundOx = 0;
  private boundOy = 0;
  private boundSx = 1;
  private boundSy = 1;

  constructor(win: any) {
    this.win = win;
    this.doc = win.document;
    ensureStylesheet(this.doc, "gloss-lightbox-css", "chrome://gloss/content/lightbox.css");

    // 悬停在阅读模式图片右上角的极简图标按钮条
    const zoomBtn = h(
      this.doc,
      "button",
      { class: "glo-lb-hbtn", title: "全屏高清查看（双击图片也可打开）" },
      [
        svgIcon(
          this.doc,
          ["M10 2.5h3.5V6", "M6 13.5H2.5V10", "M13.5 2.5L9.2 6.8", "M2.5 13.5l4.3-4.3"],
          13,
        ),
      ],
    );
    const jumpPdfBtn = h(
      this.doc,
      "button",
      { class: "glo-lb-hbtn", title: "切回原版 PDF 定位此图" },
      [
        svgIcon(
          this.doc,
          [
            "M9.5 2.5h4v4",
            "M13.5 2.5L7.5 8.5",
            "M12 9v3.2a1.3 1.3 0 0 1-1.3 1.3H3.8A1.3 1.3 0 0 1 2.5 12.2V5.3A1.3 1.3 0 0 1 3.8 4H7",
          ],
          13,
        ),
      ],
    );
    zoomBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.hovered) void this.open(this.hovered);
    });
    jumpPdfBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.hovered) void this.openInPdf(this.hovered);
    });
    this.hoverBar = h(this.doc, "div", { class: "glo-lb-hover", hidden: "true" }, [
      zoomBtn,
      h(this.doc, "span", { class: "glo-lb-hsep" }),
      jumpPdfBtn,
    ]);
    this.hoverBar.addEventListener("mouseenter", () => clearTimeout(this.hoverTimer));
    this.hoverBar.addEventListener("mouseleave", () => this.scheduleHideHover());

    // 右上角极简圆形关闭按钮
    const closeBtn = h(this.doc, "button", { class: "glo-lb-close", title: "关闭（Esc）" }, [
      svgIcon(this.doc, ["M4 4l8 8", "M12 4l-8 8"], 15),
    ]);
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.close();
    });

    // 底部悬浮极简磨砂胶囊控制条
    this.zoomLabel = h(this.doc, "button", {
      class: "glo-lb-zoom",
      title: "点击复位 100%（双击图片也可复位）",
      text: "100%",
    });
    const outBtn = h(this.doc, "button", { class: "glo-lb-ibtn", title: "缩小（-）" }, [
      svgIcon(this.doc, ["M3.5 8h9"], 14),
    ]);
    const inBtn = h(this.doc, "button", { class: "glo-lb-ibtn", title: "放大（+）" }, [
      svgIcon(this.doc, ["M8 3.5v9", "M3.5 8h9"], 14),
    ]);
    this.pdfSep = h(this.doc, "span", { class: "glo-lb-sep" });
    this.pdfBtn = h(
      this.doc,
      "button",
      { class: "glo-lb-tbtn", title: "切回原版 PDF 并定位到此图" },
      [
        svgIcon(
          this.doc,
          [
            "M9.5 2.5h4v4",
            "M13.5 2.5L7.5 8.5",
            "M12 9v3.2a1.3 1.3 0 0 1-1.3 1.3H3.8A1.3 1.3 0 0 1 2.5 12.2V5.3A1.3 1.3 0 0 1 3.8 4H7",
          ],
          13,
        ),
        h(this.doc, "span", { text: "原版 PDF" }),
      ],
    ) as HTMLButtonElement;

    outBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setTransform(this.scale / 1.25, this.tx, this.ty);
    });
    inBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setTransform(this.scale * 1.25, this.tx, this.ty);
    });
    this.zoomLabel.addEventListener("click", (e) => {
      e.stopPropagation();
      this.resetTransform();
    });
    this.pdfBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = this.activeTarget;
      this.close();
      if (target) void this.openInPdf(target);
    });

    const dock = h(this.doc, "div", { class: "glo-lb-dock" }, [
      outBtn,
      this.zoomLabel,
      inBtn,
      this.pdfSep,
      this.pdfBtn,
    ]);

    this.imgEl = h(this.doc, "img", {
      class: "glo-lb-img",
      draggable: "false",
    }) as HTMLImageElement;
    this.stage = h(this.doc, "div", { class: "glo-lb-stage" }, [this.imgEl]);
    this.overlay = h(this.doc, "div", { class: "glo-lb-overlay", hidden: "true" }, [
      this.stage,
      closeBtn,
      dock,
    ]);

    this.imgEl.addEventListener("dragstart", (e) => e.preventDefault());
    this.stage.addEventListener("dragstart", (e) => e.preventDefault());
    this.stage.addEventListener("wheel", this.onStageWheel, { passive: false });
    this.stage.addEventListener("mousedown", this.onStageDown);
    this.stage.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      this.resetTransform();
    });
    this.overlay.addEventListener("click", (e) => {
      if (this.didDrag) {
        this.didDrag = false;
        return;
      }
      if (e.target === this.overlay || e.target === this.stage) this.close();
    });

    this.doc.documentElement.append(this.hoverBar, this.overlay);
    this.win.addEventListener("keydown", this.onKeyDown, true);
  }

  /** 与当前活跃阅读器视图同步：处于阅读模式时挂载图片监听，否则清理并隐藏悬停条 */
  sync(reader: any, ox: number, oy: number, sx: number, sy: number): void {
    const sdt = reader ? getSdtView(reader) : null;
    this.boundOx = ox;
    this.boundOy = oy;
    this.boundSx = sx || 1;
    this.boundSy = sy || 1;

    if (!sdt) {
      this.unbind();
      this.hideHover();
      return;
    }

    let win: Window | null = null;
    try {
      const raw = waive(sdt._iframeWindow);
      win = raw ? Components.utils.unwaiveXrays(raw) : null;
    } catch {
      win = null;
    }
    if (!win) {
      this.unbind();
      return;
    }
    if (win === this.boundWin) return;
    this.unbind();
    this.boundReader = reader;
    this.boundSdt = sdt;
    this.boundWin = win;
    win.addEventListener("mousemove", this.onSdtMove, true);
    win.addEventListener("dblclick", this.onSdtDblClick, true);
    win.addEventListener("scroll", this.onSdtScroll, true);
  }

  destroy(): void {
    this.unbind();
    this.close();
    this.hideHover();
    this.win.removeEventListener("keydown", this.onKeyDown, true);
    this.hoverBar.remove();
    this.overlay.remove();
    // #gloss-lightbox-css 仅由本窗口 SdtLightbox 实例注入，销毁时同步移除；#gloss-tokens-css 为共享样式表不移除
    this.doc.getElementById("gloss-lightbox-css")?.remove();
  }

  // ------------------------------------------------------------------ SDT events

  private unbind(): void {
    if (!this.overlay.hidden) this.close();
    const win = this.boundWin;
    this.boundWin = null;
    this.boundReader = null;
    this.boundSdt = null;
    if (!win) return;
    try {
      win.removeEventListener("mousemove", this.onSdtMove, true);
      win.removeEventListener("dblclick", this.onSdtDblClick, true);
      win.removeEventListener("scroll", this.onSdtScroll, true);
    } catch {
      // iframe window gone
    }
  }

  private findFigureFromEvent(e: Event): HoveredFigure | null {
    if (!this.boundReader || !this.boundSdt) return null;
    const rawTarget = e.target as Element | null;
    if (!rawTarget || typeof rawTarget.closest !== "function") return null;
    const img = (
      rawTarget.tagName === "IMG" ? rawTarget : rawTarget.closest("img")
    ) as HTMLImageElement | null;
    const fig = rawTarget.closest(
      "figure.gloss-formula, figure.sdt-source-crop, figure.sdt-image, figure[data-ref-path]",
    );
    if (rawTarget.closest("button")) return null;
    const figureEl = fig || img;
    if (!figureEl) return null;
    const rect = figureEl.getBoundingClientRect();
    // 过滤极小图标，避免误触
    if (!figureEl.matches(".sdt-math") && (rect.width < 48 || rect.height < 36)) return null;
    const refHost = figureEl.closest("[data-ref-path]");
    const refPath = refHost?.getAttribute("data-ref-path") || "";
    const resolvedImg = img || (figureEl.querySelector?.("img") as HTMLImageElement | null);
    return {
      reader: this.boundReader,
      sdt: this.boundSdt,
      img: resolvedImg,
      figureEl,
      refPath,
    };
  }

  private onSdtMove = (e: MouseEvent): void => {
    if (!this.overlay.hidden) return;
    const hit = this.findFigureFromEvent(e);
    if (!hit) {
      this.scheduleHideHover();
      return;
    }
    clearTimeout(this.hoverTimer);
    this.hovered = hit;
    const r = hit.figureEl.getBoundingClientRect();
    const right = this.boundOx + r.right * this.boundSx;
    const top = this.boundOy + r.top * this.boundSy;
    this.hoverBar.hidden = false;
    const bw = this.hoverBar.offsetWidth || 56;
    this.hoverBar.style.left = `${Math.max(8, Math.round(right - bw - 8))}px`;
    this.hoverBar.style.top = `${Math.max(8, Math.round(top + 8))}px`;
  };

  private onSdtDblClick = (e: MouseEvent): void => {
    const hit = this.findFigureFromEvent(e);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    void this.open(hit);
  };

  private onSdtScroll = (): void => {
    this.hideHover();
  };

  private scheduleHideHover(): void {
    clearTimeout(this.hoverTimer);
    this.hoverTimer = setTimeout(() => this.hideHover(), 220);
  }

  private hideHover(): void {
    clearTimeout(this.hoverTimer);
    this.hoverBar.hidden = true;
    this.hovered = null;
  }

  // ------------------------------------------------------------------ lightbox

  private async open(target: HoveredFigure): Promise<void> {
    this.hideHover();
    const token = ++this.openToken;
    this.activeTarget = target;
    this.resetTransform();

    const fallbackSrc = target.img?.currentSrc || target.img?.src || "";
    this.imgEl.src = fallbackSrc;
    const source = resolveSdtSource(target.figureEl, target.sdt?._structure, target.refPath);
    this.pdfBtn.hidden = this.pdfSep.hidden = !target.refPath && !source;
    this.overlay.hidden = false;
    this.overlay.tabIndex = -1;
    this.overlay.focus();

    // 优先反查原版 PDF 矢量区域（合并公式块或原生 ref-path）并渲染超清大图（最长边 2400px）
    if (source) {
      try {
        const rendered = await renderRegion(target.reader, source.pageIndex, source.rect, 2400);
        if (token !== this.openToken || this.overlay.hidden) return;
        this.imgEl.src = rendered.dataUrl;
        return;
      } catch {
        // 回退到阅读模式内嵌图片
      }
    }
  }

  private close(): void {
    this.openToken++;
    this.stopDrag();
    if (!this.overlay.hidden && this.overlay.contains(this.doc.activeElement)) {
      this.boundWin?.focus();
    }
    this.overlay.hidden = true;
    this.activeTarget = null;
    this.didDrag = false;
    this.imgEl.removeAttribute("src");
  }

  /** 一键切回原版 PDF 并精准定位到该图表所在页面与区域 */
  private async openInPdf(target: HoveredFigure): Promise<void> {
    const info = resolveSdtSource(target.figureEl, target.sdt?._structure, target.refPath);
    if (isReadingModeEnabled(target.reader)) {
      toggleReadingMode(target.reader);
      for (let i = 0; i < 25; i++) {
        if (!isReadingModeEnabled(target.reader)) break;
        await new Promise((r) => setTimeout(r, 60));
      }
    }
    if (!info) return;
    try {
      const pv = getPrimaryView(target.reader);
      const viewWin = getViewerWindow(target.reader);
      if (pv && typeof pv.navigateToPosition === "function" && viewWin) {
        pv.navigateToPosition(
          Components.utils.cloneInto({ pageIndex: info.pageIndex, rects: [info.rect] }, viewWin),
          Components.utils.cloneInto({ block: "center" }, viewWin),
        );
      } else {
        const viewer = waive(viewWin?.PDFViewerApplication?.pdfViewer);
        viewer?.scrollPageIntoView?.(
          Components.utils.cloneInto({ pageNumber: info.pageIndex + 1 }, viewWin),
        );
      }
    } catch {
      // ignore navigation errors
    }
  }

  // ------------------------------------------------------------------ pan & zoom

  private resetTransform(): void {
    this.setTransform(1, 0, 0);
  }

  private setTransform(scale: number, tx: number, ty: number): void {
    this.scale = clamp(scale, 0.5, 5);
    this.tx = tx;
    this.ty = ty;
    this.imgEl.style.transform = `translate3d(${Math.round(this.tx)}px, ${Math.round(this.ty)}px, 0) scale(${this.scale.toFixed(3)})`;
    this.zoomLabel.textContent = `${Math.round(this.scale * 100)}%`;
  }

  private onStageWheel = (e: WheelEvent): void => {
    if (this.overlay.hidden) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    this.setTransform(this.scale * factor, this.tx, this.ty);
  };

  private onStageDown = (e: MouseEvent): void => {
    if (e.button !== 0 || this.overlay.hidden) return;
    e.preventDefault();
    this.dragging = true;
    this.didDrag = false;
    this.dragStartX = e.clientX;
    this.dragStartY = e.clientY;
    this.dragBaseX = this.tx;
    this.dragBaseY = this.ty;
    this.stage.classList.add("glo-lb-dragging");
    this.win.addEventListener("mousemove", this.onDragMove, true);
    this.win.addEventListener("mouseup", this.onDragUp, true);
    this.win.addEventListener("blur", this.onDragUp);
  };

  private onDragMove = (e: MouseEvent): void => {
    if (!this.dragging) return;
    e.preventDefault();
    const dx = e.clientX - this.dragStartX;
    const dy = e.clientY - this.dragStartY;
    if (!this.didDrag && Math.hypot(dx, dy) > 4) this.didDrag = true;
    this.setTransform(this.scale, this.dragBaseX + dx, this.dragBaseY + dy);
  };

  private onDragUp = (): void => {
    this.stopDrag();
  };

  private stopDrag(): void {
    if (!this.dragging) return;
    this.dragging = false;
    this.stage.classList.remove("glo-lb-dragging");
    this.win.removeEventListener("mousemove", this.onDragMove, true);
    this.win.removeEventListener("mouseup", this.onDragUp, true);
    this.win.removeEventListener("blur", this.onDragUp);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.overlay.hidden || e.ctrlKey || e.metaKey) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }
    if (!this.overlay.contains(e.target as Node)) return;
    if (e.key === "Tab") {
      const buttons = Array.from(
        this.overlay.querySelectorAll<HTMLButtonElement>("button:not([hidden]):enabled"),
      );
      const index = buttons.indexOf(this.doc.activeElement as HTMLButtonElement);
      e.preventDefault();
      const next = e.shiftKey
        ? index <= 0
          ? buttons.length - 1
          : index - 1
        : (index + 1) % buttons.length;
      buttons[next]?.focus();
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      this.setTransform(this.scale * 1.2, this.tx, this.ty);
    } else if (e.key === "-") {
      e.preventDefault();
      this.setTransform(this.scale / 1.2, this.tx, this.ty);
    } else if (e.key === "0") {
      e.preventDefault();
      this.resetTransform();
    }
  };
}
