import { showFormulaText } from "./sdt-formulas";
/**
 * 文章脉络 navigator: a resident floating card on the left of the reader. It sits
 * in the blank margin left of the PDF pages when there is room (translucent) and
 * floats over the page edge otherwise; the user can collapse it to a small edge
 * tab. The outline is generated only when the user asks for it. Clicking a node
 * scrolls the PDF to the paragraph / figure and draws a translucent guide
 * (connector + soft box) that fades out by itself.
 */
import { prepareImport, saveImport } from "../outline-import";
import { colorRoles, readingColors, ROLE_COLORS, SECTION_COLORS } from "../../shared/reading-colors";
import { guideConnectorPath, makeSvgEl, SVG_NS } from "./outline-svg";
import { getPref, getSettings, saveSettings, setPref, type QuickAction } from "../config";
import { saveRegionHighlight, sortIndex } from "../annotate";
import { refreshAgyModels } from "../agents/agy";
import { globalEvents } from "../events";
import { listModels, type ModelInfo } from "../llm";
import type { Selection } from "../quick";
import {
  findReader,
  getPageLabel,
  getReadingModeButton,
  getSdtView,
  isReadingModeEnabled,
  toggleReadingMode,
  waive,
} from "../reader-utils";
import { readingPageSpan, findNormalizedQuoteRange, findSdtBlockForRect, mergeClientRects } from "../outline-geometry";
import type { ContextTracker, PaperContext } from "../context";
import { resolveAnchor, type AnchorRegion, type OutlineService, type OutlineState } from "../outline";
import { outlineToMarkdown, RELATION_LABELS, flattenOutline, type OutlineAnchor, type OutlineNode, type OutlineSection, type PaperOutline } from "../outline-schema";
import { paperKey } from "../paper";
import { ensureStylesheet, h } from "./dom";
import { saveReadingFile } from "./save-file";
import { ReadingRegions } from "./sdt-regions";
import { ReadingLayout, revealReadingBlock } from "./sdt-reading";
import { SdtLightbox } from "./sdt-lightbox";
import { SdtOutlineNavPatch } from "./sdt-nav-patch";
import { logoMark } from "./mark";

/** Navigator column width bounds (px). */
const MIN_W = 200;
const MAX_W = 640;
/** Narrowest PDF area we accept before floating over the page instead of reserving a column. */
const MIN_PDF_W = 380;

export interface OutlineHost {
  /** Run a selection quick action (explain / translate / …) on a passage. */
  runQuickAction(reader: any, action: QuickAction, sel: Selection, anchor: DOMRect | null): void;
  /** Quote a passage into the chat side panel. */
  askInPanel(text: string, pageLabel: string): void;
}

interface Guide {
  nodeId: string;
  region: AnchorRegion;
  /** Representative colour of the node that was clicked (guide marks + one-click highlight). */
  color: string;
  raf: number;
  /** Highlight box and key-sentence line boxes in main-window coordinates (last frame). */
  box: Box | null;
  focus: Box[];
  /** Offset of the pdf.js document (to map viewer events to main-window coordinates). */
  ox: number;
  oy: number;
}

/** Something whose key sentence the hover popup acts on: the jump highlight or a key mark. */
interface PopTarget {
  nodeId: string;
  region: AnchorRegion;
  color: string;
  /** Key-sentence line boxes in main-window coordinates (kept current by the owner's frame loop). */
  focus: Box[];
}

/** One key block (+ its key sentence) in the "show all key passages" layer. */
interface MarkItem extends PopTarget {
  box: Box | null;
  els: { box: SVGElement; focus: SVGElement[]; lines: SVGElement[] };
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

type ViewMode = "pdf" | "sdt";

interface SdtTarget {
  blockEl: Element | null;
  focusRange: Range | null;
  /** true 表示 focusRange 由 Zotero 原生 toDisplayedRange 映射得到，可安全走 navigateToSelector */
  nativeRange?: boolean;
  pageFallback?: boolean;
}

interface Geometry {
  viewMode: ViewMode;
  /** The visible reading scroll area (PDF viewer container or SDT reading frame). */
  view: Box;
  /** Left edge and width of the reader's view host (the area the column is carved from). */
  hostLeft: number;
  hostWidth: number;
  /** Offset of the active view document in main-window coordinates. */
  ox: number;
  oy: number;
  app: any;
  pv: any;
  sdt: any;
}

/** docked: own column, PDF pushed right; floating: over the page edge (reader too narrow); pill: collapsed. */
type Mode = "docked" | "floating" | "pill" | "none";

export class OutlineGutter {
  private win: any;
  private doc: Document;
  private root!: HTMLElement;
  private gutter!: HTMLElement;
  private body!: HTMLElement;
  private pill!: HTMLElement;
  private guideSvg!: SVGSVGElement;
  private ctx: PaperContext | null = null;
  private reader: any = null;
  private outline: PaperOutline | null = null;
  private mode: Mode = "none";
  private viewMode: ViewMode = "pdf";
  private activeSdt: any = null;
  private sdtTargetCache = new WeakMap<object, Map<string, SdtTarget>>();
  private guideModeRev = 0;
  private loadingSince = 0;
  private resizer!: HTMLElement;
  private width = 0;
  private dragging = false;
  private moving: { x: number; y: number } | null = null;
  /** Readers whose PDF view we shrank to make room for the column. */
  private reserved = new Set<any>();
  private expanded = new Map<string, Set<string>>();
  private rows = new Map<string, HTMLElement>();
  /** Latest data per node id (handlers read from here, so streamed updates take effect). */
  private nodeData = new Map<string, OutlineNode>();
  /** Section ids already shown per paper (only first appearance auto-expands). */
  private seen = new Map<string, Set<string>>();
  private tree: HTMLElement | null = null;
  private treeKey = "";
  private headEl: HTMLElement | null = null;
  private headSig = "";
  private modelBarEl: HTMLElement | null = null;
  private modelSig = "";
  private menu!: HTMLElement;
  private importing = false;
  private menuKind: "actions" | "model" | "thinking" | null = null;
  private progress: { key: string; el: HTMLElement; stage: HTMLElement; skeleton: HTMLElement } | null = null;
  private think: { el: HTMLElement; body: HTMLElement } | null = null;
  private oneEl: HTMLElement | null = null;
  private activeId: string | null = null;
  private timer: any = null;
  private guide: Guide | null = null;
  private popTarget: PopTarget | null = null;
  /** Last active viewer offset + CSS scale factor in main-window coordinates (maps viewer events). */
  private vo = { ox: 0, oy: 0, sx: 1, sy: 1 };
  /** "Show all key passages" layer. */
  private marks: { key: string; items: MarkItem[]; svg: SVGSVGElement; clip: SVGElement; raf: number; sig: string } | null = null;
  private marksToken = 0;
  private colors = readingColors("");
  /** Zotero reader popups (annotation / selection / citation …) in main-window coordinates. */
  private popupBoxes: Box[] = [];
  private popupSig = "";
  private holeSig = "";
  private readerObs: { doc: any; mo: any } | null = null;
  private popupRaf = 0;
  private pop!: HTMLElement;
  private popOpen = false;
  private popTimer: any = null;
  private viewerWin: any = null;
  private resizeRaf = 0;
  private lastViewW = 0;
  private lastViewReader: any = null;
  private renderedKey = "";
  private unsubs: (() => void)[] = [];
  private lastPage = -1;
  private lightbox: SdtLightbox;
  private regions = new ReadingRegions();
  private readingLayout = new ReadingLayout();
  private sdtNavPatch = new SdtOutlineNavPatch();

  constructor(
    win: any,
    private service: OutlineService,
    private context: ContextTracker,
    private host: OutlineHost,
  ) {
    this.win = win;
    this.doc = win.document;
    this.build();
    this.lightbox = new SdtLightbox(win);
    this.unsubs.push(
      context.changes.on((c) => this.attach(c)),
      service.changes.on((ch) => {
        if (this.ctx && ch.key === paperKey(this.ctx.ref)) this.render(ch.state);
      }),
      globalEvents.on((ev) => {
        if (ev.type === "settings-changed" && this.ctx) {
          this.width = getSettings().outlineWidth;
          this.modelSig = "";
          this.renderedKey = "";
          this.render(this.service.state(this.ctx.ref));
        }
      }),
    );
    this.timer = setInterval(() => this.tick(), 300);
    this.attach(context.get());
  }

  // ------------------------------------------------------------------ DOM

  private build(): void {
    const doc = this.doc;
    ensureStylesheet(doc, "zoteropi-outline-css", "chrome://zoteropi/content/outline.css");
    this.root = h(doc, "div", { class: "zpo-root" });
    this.gutter = h(doc, "div", { class: "zpo-gutter", hidden: "true" });
    this.body = h(doc, "div", { class: "zpo-body" });
    this.pill = h(doc, "div", { class: "zpo-pill", hidden: "true", title: "文章脉络" }, [
      h(doc, "span", { class: "zpo-pill-logo" }, [logoMark(doc, 11)]),
      h(doc, "span", { class: "zpo-pill-text", text: "脉络" }),
    ]);
    this.pill.addEventListener("click", () => this.onPill());
    this.gutter.addEventListener("wheel", (e) => this.onWheel(e as WheelEvent), { passive: true });
    this.guideSvg = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
    this.guideSvg.setAttribute("class", "zpo-guide");
    this.resizer = h(doc, "div", { class: "zpo-resizer", hidden: "true", title: "拖动调整脉络宽度（PDF 随之缩放）" });
    this.resizer.addEventListener("pointerdown", (e) => this.startResize(e as PointerEvent));
    this.resizer.addEventListener("dblclick", () => {
      this.width = 300;
      saveSettings({ outlineWidth: 300 });
      this.layout();
    });
    this.menu = h(doc, "div", { class: "zpo-menu", hidden: "true" });
    this.root.append(this.gutter, this.resizer, this.pill, this.guideSvg, this.menu);
    this.buildPop();
    doc.addEventListener("pointerdown", this.onDocDown, true);
    doc.addEventListener("keydown", this.onMenuKey, true);
    doc.documentElement.appendChild(this.root);
  }

  private onDocDown = (e: Event): void => {
    if (!this.menuKind) return;
    const t = e.target as Node | null;
    if (t && (this.menu.contains(t) || this.headEl?.contains(t) || this.modelBarEl?.contains(t))) return;
    this.closeMenu();
  };

  private onMenuKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.menuKind) {
      e.stopPropagation();
      this.closeMenu();
    }
  };

  private closeMenu(): void {
    if (!this.menuKind) return;
    this.menuKind = null;
    this.menu.hidden = true;
    this.menu.textContent = "";
  }

  /** The margin must not swallow scrolling: pass the wheel to the active viewer when the outline can't scroll that way. */
  private onWheel(e: WheelEvent): void {
    const b = this.body;
    const canScroll = b.isConnected && (e.deltaY < 0 ? b.scrollTop > 0 : b.scrollTop + b.clientHeight < b.scrollHeight - 1);
    if (canScroll && b.contains(e.target as Node)) return;
    try {
      const sdt = getSdtView(this.reader);
      if (sdt) {
        const sw = waive(sdt._iframeWindow);
        if (!sw) return;
        const line = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? sw.innerHeight : 1;
        sw.scrollBy(e.deltaX * line, e.deltaY * line);
        return;
      }
      const pv = waive(waive(this.reader?._internalReader)?._primaryView);
      const container = waive(waive(waive(pv?._iframeWindow)?.PDFViewerApplication)?.pdfViewer?.container);
      const line = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? container.clientHeight : 1;
      container.scrollBy(e.deltaX * line, e.deltaY * line);
    } catch {
      // reader gone
    }
  }

  private copy(button: HTMLElement, text: string): void {
    if (!text || button.dataset.copying) return;
    const label = button.textContent;
    button.dataset.copying = "1";
    try {
      Zotero.Utilities.Internal.copyTextToClipboard(text);
      button.textContent = "✓";
    } catch {
      button.textContent = "×";
    }
    setTimeout(() => {
      button.textContent = label;
      delete button.dataset.copying;
    }, 1200);
  }

  private btn(label: string, title: string, fn: () => void): HTMLElement {
    const b = h(this.doc, "button", { class: "zpo-btn", title, text: label });
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      fn();
    });
    return b;
  }

  // ------------------------------------------------------------------ context

  private attach(ctx: PaperContext | null): void {
    const reader = ctx?.source === "reader" && ctx.attachmentID ? findReader(ctx.attachmentID) : null;
    const isPdf = reader && (reader.type === "pdf" || reader._type === "pdf" || !reader.type);
    // 脉络和坐标跟随附件。保留对话和文献上下文的父条目引用。
    const attachment = isPdf && Zotero.Items.get(ctx!.attachmentID);
    if (attachment) ctx = { ...ctx!, ref: { libraryID: attachment.libraryID, itemKey: attachment.key } };
    const sameKey = reader === this.reader && ctx && this.ctx && paperKey(ctx.ref) === paperKey(this.ctx.ref);
    this.ctx = isPdf ? ctx : null;
    this.reader = isPdf ? reader : null;
    if (!sameKey) {
      this.closeMenu();
      this.cancelGuide();
      this.removeMarks();
      this.renderedKey = "";
      this.lastPage = -1;
    }
    this.syncViewMode(false);
    this.syncViewerListeners();
    if (!this.ctx) {
      this.outline = null;
      this.layout();
      return;
    }
    const ref = this.ctx.ref;
    this.render(this.service.state(ref));
    void this.service.load(ref).then((st) => {
      if (this.ctx && paperKey(this.ctx.ref) === paperKey(ref)) this.render(st);
    });
    this.layout();
  }

  /** Detect switching between Zotero PDF view and Reading Mode (SDTView) and re-sync layout/overlays. */
  private syncViewMode(rerender = true): void {
    const sdt = this.reader ? getSdtView(this.reader) : null;
    this.sdtNavPatch.sync(this.reader, sdt);
    const mark = this.reader?._iframeWindow?.document?.querySelector(".zpi-region-mark");
    const display = sdt ? "inline-flex" : "none";
    if (mark && mark.style.display !== display) mark.style.display = display;
    const nextMode: ViewMode = sdt ? "sdt" : "pdf";
    if (nextMode === this.viewMode && sdt === this.activeSdt) return;
    this.viewMode = nextMode;
    this.activeSdt = sdt;
    this.guideModeRev++;
    this.root.setAttribute("data-view-mode", nextMode);
    this.lastPage = -1;
    this.lastViewW = 0;
    this.headSig = "";
    this.renderedKey = "";
    if (!rerender) return;
    this.syncViewerListeners();
    this.layout();
    if (this.ctx) this.render(this.service.state(this.ctx.ref));
    this.syncMarks();
  }

  // ------------------------------------------------------------------ geometry

  private geometry(): Geometry | null {
    const r = this.reader;
    if (!r) return null;
    try {
      const frame: Element | undefined = r._iframe;
      if (!frame || !(frame as any).isConnected) return null;
      const R = frame.getBoundingClientRect();
      if (R.width < 80 || R.height < 80) return null;
      const pv = waive(waive(r._internalReader)?._primaryView);
      const sdt = getSdtView(r);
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
        const view = { left: ox, top: oy, right: ox + I.width, bottom: oy + I.height };
        this.vo = { ox, oy, sx, sy };
        return { viewMode: "sdt", view, hostLeft: R.left + H.left, hostWidth: H.width, ox, oy, app: null, pv: pv || null, sdt };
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
      const view = { left: ox + C.left, top: oy + C.top, right: ox + Math.min(C.right, I.width), bottom: oy + Math.min(C.bottom, I.height) };
      this.vo = { ox, oy, sx: 1, sy: 1 };
      return { viewMode: "pdf", view, hostLeft: R.left + H.left, hostWidth: H.width, ox, oy, app, pv, sdt: null };
    } catch {
      return null;
    }
  }

  /**
   * Shrink (px > 0) or restore (px = 0) the active reader view (PDF or Reading Mode) so the column
   * doesn't cover the text. Inline reservation is cleared on the inactive sibling view without
   * touching Zotero's own visibility/position styles.
   *
   * Note: Zotero's DOMView/SDTView (`_resizeIframeImmediate`) explicitly sets pixel `width` on both
   * `sdt._iframe` and `sdt._iframeDocument.documentElement` to `host.clientWidth` whenever `host`
   * resizes (e.g. toggling Zotero's left/right sidebars). We therefore always synchronize both widths
   * to `host.clientWidth - px` so the centered reading column never shifts off-center.
   */
  private reserve(reader: any, px: number, right = false): void {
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
        const wantW = hostW > 0 ? `${Math.max(1, Math.floor((hostW - reservePx) * dpr) / dpr)}px` : "";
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
        if (activeIframe.style.marginInlineStart !== start) activeIframe.style.marginInlineStart = start;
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
      Zotero.debug(`[ZoteroPi] outline reserve: ${e}`);
    }
  }

  private releaseAll(except?: any): void {
    for (const r of [...this.reserved]) if (r !== except) this.reserve(r, 0);
  }

  private startMove(e: PointerEvent): void {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    const g = this.geometry();
    if (!g) return;
    const handle = e.currentTarget as HTMLElement;
    const card = this.gutter.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      if (!this.moving && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5) return;
      this.moving = {
        x: Math.round(card.left - g.hostLeft + ev.clientX - e.clientX),
        y: Math.round(card.top - g.view.top + ev.clientY - e.clientY),
      };
      this.layout();
    };
    const finish = (ev: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", finish);
      handle.removeEventListener("lostpointercapture", finish);
      if (!this.moving) return;
      const { x, y } = this.moving;
      this.moving = null;
      if (ev.type === "pointerup") {
        const side = x <= 14 ? "left" : x + card.width >= g.hostWidth - 14 ? "right" : "floating";
        saveSettings({ outlineSide: side, outlineX: x, outlineY: y });
      }
      this.layout();
    };
    handle.setPointerCapture(e.pointerId);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("lostpointercapture", finish);
  }

  private startResize(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = this.resizer;
    const startX = e.clientX;
    const startW = this.width;
    const direction = getSettings().outlineSide === "right" ? -1 : 1;
    el.setPointerCapture(e.pointerId);
    this.dragging = true;
    this.root.classList.add("zpo-resizing");
    let raf = 0;
    const move = (ev: PointerEvent) => {
      this.width = startW + direction * (ev.clientX - startX);
      if (!raf) {
        raf = this.win.requestAnimationFrame(() => {
          raf = 0;
          this.layout();
        });
      }
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      this.dragging = false;
      this.root.classList.remove("zpo-resizing");
      this.layout();
      saveSettings({ outlineWidth: Math.round(this.width) });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  private tick(): void {
    this.syncViewMode(true);
    this.regions.sync(this.reader, this.activeSdt);
    this.syncViewerListeners();
    this.layout();
    this.updatePopups();
    this.updateReadingPosition();
    const el = this.gutter.querySelector(".zpo-elapsed");
    if (el && this.loadingSince) el.textContent = `${Math.round((Date.now() - this.loadingSince) / 1000)}s`;
  }

  private layout(): void {
    const g = this.ctx ? this.geometry() : null;
    const settings = getSettings();
    this.readingLayout.sync(waive(this.activeSdt?._iframeDocument), settings, this.reader, this.activeSdt?._structure);
    const visible = settings.outlineVisible;
    const right = !this.moving && settings.outlineSide === "right";
    const floating = this.moving || settings.outlineSide === "floating";
    if (!this.dragging) this.width = this.width || settings.outlineWidth || 300;
    let mode: Mode = "none";
    let width = 0;
    if (g) {
      const maxW = Math.max(MIN_W, Math.min(MAX_W, g.hostWidth * 0.55));
      width = Math.max(MIN_W, Math.min(maxW, this.width));
      this.width = width;
      if (!visible) mode = "pill";
      else if (!floating && g.hostWidth - width >= MIN_PDF_W) mode = "docked";
      else mode = "floating";
    }
    // Only the current reader keeps its column; others go back to full width
    this.releaseAll(mode === "docked" ? this.reader : undefined);
    if (mode === "docked") this.reserve(this.reader, width, right);
    else if (this.reader) this.reserve(this.reader, 0);
    this.keepViewport();

    if (mode !== this.mode) {
      this.mode = mode;
      this.root.setAttribute("data-mode", mode);
      if (mode === "none") this.cancelGuide();
    }
    const showCard = mode === "docked" || mode === "floating";
    this.gutter.hidden = !showCard;
    this.resizer.hidden = !showCard;
    // 工具栏已提供「文章脉络」图标入口，收起后不再在正文边缘显示悬浮标签遮挡阅读。
    this.pill.hidden = true;
    this.lightbox.sync(g && g.viewMode === "sdt" ? this.reader : null, this.vo.ox, this.vo.oy, this.vo.sx, this.vo.sy);
    if (!g) return;
    const height = g.view.bottom - g.view.top - 16;
    const offset = floating ? Math.max(8, Math.min(height - 100, this.moving?.y ?? settings.outlineY)) : 8;
    const top = g.view.top + offset;
    if (showCard) {
      const cardW = mode === "docked" ? width - 12 : Math.min(width, g.hostWidth - 24);
      const maxLeft = g.hostWidth - cardW - 6;
      const left = g.hostLeft + (floating ? Math.max(6, Math.min(maxLeft, this.moving?.x ?? settings.outlineX)) : right ? maxLeft : 6);
      this.place(this.gutter, left, top, cardW, height + 8 - offset);
      const r = this.gutter.getBoundingClientRect();
      Object.assign(this.resizer.style, { left: `${Math.round(right ? left - 7 : left + cardW + 1)}px`, top: `${Math.round(top)}px`, height: `${Math.round(Math.max(r.height, 60))}px` });
    } else if (mode === "pill") {
      this.pill.style.left = `${g.hostLeft + (right ? g.hostWidth - this.pill.offsetWidth - 6 : 6)}px`;
      this.pill.style.top = `${g.view.top + 48}px`;
      this.pill.setAttribute("data-hidden-pref", String(!visible));
    }
  }

  private place(el: HTMLElement, left: number, top: number, width: number, height: number): void {
    const s = el.style;
    const px = (n: number) => `${Math.round(n)}px`;
    if (s.left !== px(left)) s.left = px(left);
    if (s.top !== px(top)) s.top = px(top);
    if (s.width !== px(width)) s.width = px(width);
    // Shrink to content; scroll inside when taller than the view
    if (s.maxHeight !== px(height)) s.maxHeight = px(height);
  }

  private onPill(): void {
    this.setExpanded(true);
  }

  private setExpanded(expanded: boolean): void {
    if (!expanded) this.closeMenu();
    saveSettings({ outlineVisible: expanded });
    this.layout();
  }

  /** Toolbar / menu toggle: expand or collapse the navigator. */
  toggle(): void {
    this.setExpanded(!getSettings().outlineVisible);
  }

  private buildModelBar(
    configuredModel: string,
    effectiveModel: string,
    thinking: string,
    models: ModelInfo[],
    curModel: ModelInfo | undefined,
    fixedEffort: boolean,
    streaming: boolean,
  ): HTMLElement {
    const doc = this.doc;
    const labels: Record<string, string> = { off: "关闭", minimal: "极简", low: "低", medium: "中", high: "高", xhigh: "很高", max: "最大" };
    const displayName = curModel ? curModel.name : effectiveModel || "选择模型";
    const modelBtn = h(
      doc,
      "button",
      {
        class: "zpo-model-btn",
        title: `脉络分析模型：${displayName}（${effectiveModel}）· 点击切换`,
        ...(streaming ? { disabled: "true" } : {}),
      },
      [h(doc, "span", { class: "zpo-model-label", text: displayName }), h(doc, "span", { class: "zpo-caret", text: "▾" })],
    );
    modelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.menuKind === "model") this.closeMenu();
      else this.openModelMenu(modelBtn);
    });

    let effortEl: HTMLElement;
    if (fixedEffort) {
      effortEl = h(doc, "span", {
        class: "zpo-effort-fixed",
        title: "该模型思考档位固定，运行时自动省略 effort 参数",
        text: "固定",
      });
    } else {
      const thinkLabel = labels[thinking] || thinking || "中";
      const btn = h(
        doc,
        "button",
        {
          class: "zpo-effort-btn",
          title: `脉络思考强度：${thinkLabel}（点击切换）`,
          ...(streaming ? { disabled: "true" } : {}),
        },
        [h(doc, "span", { text: `思考: ${thinkLabel}` }), h(doc, "span", { class: "zpo-caret", text: "▾" })],
      );
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.menuKind === "thinking") this.closeMenu();
        else this.openThinkingMenu(btn, curModel);
      });
      effortEl = btn;
    }

    return h(doc, "div", { class: "zpo-modelbar", "data-custom": String(!!configuredModel) }, [modelBtn, effortEl]);
  }

  private placeMenu(anchor: HTMLElement, minWidth = 220): void {
    const r = anchor.getBoundingClientRect();
    const g = this.gutter.getBoundingClientRect();
    const W = this.win.innerWidth;
    const H = this.win.innerHeight;
    const width = Math.max(minWidth, Math.round(g.width - 12));
    const left = Math.max(6, Math.min(Math.round(g.left + 6), W - width - 6));
    this.menu.style.width = `${width}px`;
    this.menu.style.left = `${left}px`;
    this.menu.hidden = false;
    const mh = Math.min(300, this.menu.scrollHeight || 220);
    const below = H - r.bottom - 8;
    const top = below >= mh || r.top < below ? Math.round(r.bottom + 4) : Math.max(8, Math.round(r.top - mh - 4));
    this.menu.style.top = `${top}px`;
  }

  private openActions(anchor: HTMLElement): void {
    if (this.menuKind === "actions") return this.closeMenu();
    this.menuKind = "actions";
    this.menu.textContent = "";
    const option = (label: string, fn: () => void) => {
      const button = h(this.doc, "button", { class: "zpo-menu-opt", text: label });
      button.addEventListener("click", () => {
        this.closeMenu();
        fn();
      });
      this.menu.append(button);
    };
    const sep = () => this.menu.append(h(this.doc, "div", { class: "zpo-menu-sep" }));
    const s = getSettings();
    const right = s.outlineSide === "right";
    option(right ? "停靠到左侧" : "停靠到右侧", () => {
      saveSettings({ outlineSide: right ? "left" : "right" });
      this.layout();
      if (this.ctx) this.render(this.service.state(this.ctx.ref));
    });
    option("复位位置与宽度", () => {
      this.width = 300;
      saveSettings({ outlineSide: "left", outlineX: 24, outlineY: 24, outlineWidth: 300 });
      this.layout();
      if (this.ctx) this.render(this.service.state(this.ctx.ref));
    });
    sep();
    option(this.importing ? "正在导入…" : "导入为批注", () => void this.importHighlights());
    option("复制全部", () => {
      if (this.outline) this.copy(anchor, outlineToMarkdown(this.outline, true));
    });
    option("导出 Markdown", () => {
      if (this.outline) void saveReadingFile("文章脉络", "md", outlineToMarkdown(this.outline, true))
        .catch(e => this.win.alert(String(e)));
    });
    sep();
    if (this.marksOn()) option("重新定位重点", () => {
      this.sdtTargetCache = new WeakMap();
      this.removeMarks();
      this.syncMarks();
    });
    option("全部展开 / 折叠", () => this.toggleAll());
    option("重新分析", () => this.ctx && this.service.generate(this.ctx.ref, true));
    this.placeMenu(anchor, 160);
  }

  private async importHighlights(): Promise<void> {
    const reader = this.reader;
    const outline = this.outline;
    if (!reader || !outline || this.importing) return;
    this.importing = true;
    try {
      const plan = await prepareImport(reader, outline);
      if (reader !== this.reader || outline !== this.outline) return;
      const counts = "新增 " + (plan.items.length - plan.updates) + " 条，补评论 " + plan.updates + " 条，合并重复 " + plan.merged +
        " 条，已有 " + plan.existing + " 条，跳过图表或无法唯一定位的引文 " + plan.skipped + " 条。";
      if (!plan.items.length) return this.win.alert(counts);
      if (!this.win.confirm(counts + "\n\n按主题添加高亮、标签和解读。仅补齐「脉络」高亮的空评论，保留已有评论。\n\n导入当前论文？")) return;
      const failed = await saveImport(plan);
      this.win.alert("已处理 " + (plan.items.length - failed) + " 条批注。" + (failed ? "失败 " + failed + " 条，可重试。" : ""));
    } catch (error) {
      this.win.alert("无法导入批注。" + String(error));
    } finally {
      this.importing = false;
    }
  }

  private openModelMenu(anchor: HTMLElement): void {
    const doc = this.doc;
    const s = getSettings();
    const models = listModels();
    const quick = models.find((m) => m.id === s.quickModel);
    this.menu.textContent = "";
    this.menuKind = "model";

    const addOpt = (value: string, label: string, selected: boolean, note?: string) => {
      const btn = h(doc, "button", { class: `zpo-menu-opt${selected ? " selected" : ""}` }, [
        h(doc, "span", { class: "zpo-menu-label", text: label }),
        ...(note ? [h(doc, "span", { class: "zpo-menu-note", text: note })] : []),
      ]);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        saveSettings({ outlineModel: value });
        globalEvents.emit({ type: "settings-changed" });
        this.closeMenu();
      });
      this.menu.append(btn);
    };

    addOpt("", "跟随翻译 / 结论模型", !s.outlineModel, quick ? quick.name : s.quickModel);

    const groups = new Map<string, ModelInfo[]>();
    for (const m of models) {
      let list = groups.get(m.group);
      if (!list) groups.set(m.group, (list = []));
      list.push(m);
    }
    for (const [group, list] of groups) {
      this.menu.append(h(doc, "div", { class: "zpo-menu-group", text: group }));
      for (const m of list) {
        const short = m.name.startsWith(`${group} · `) ? m.name.slice(group.length + 3) : m.name;
        const effortHint = m.source === "deepseek" ? undefined : m.thinkingLevels.length ? m.thinkingLevels.join("/") : "固定";
        addOpt(m.id, short, s.outlineModel === m.id, effortHint);
      }
    }
    if (s.outlineModel && !models.some((m) => m.id === s.outlineModel)) {
      this.menu.append(h(doc, "div", { class: "zpo-menu-group", text: "当前配置（未启用来源）" }));
      addOpt(s.outlineModel, s.outlineModel, true);
    }

    this.menu.append(h(doc, "div", { class: "zpo-menu-sep" }));
    if (s.cliAgyEnabled) {
      const syncBtn = h(doc, "button", { class: "zpo-menu-opt" }, [
        h(doc, "span", { class: "zpo-menu-label", text: "↻ 刷新 Antigravity 模型列表" }),
      ]);
      syncBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        syncBtn.setAttribute("disabled", "true");
        (syncBtn.firstElementChild as HTMLElement).textContent = "同步中…";
        void refreshAgyModels()
          .then(() => {
            if (this.menuKind === "model" && this.modelBarEl) {
              const btn = this.modelBarEl.querySelector(".zpo-model-btn") as HTMLElement | null;
              if (btn) this.openModelMenu(btn);
            }
          })
          .catch((err) => {
            (syncBtn.firstElementChild as HTMLElement).textContent = `同步失败：${err?.message || err}`;
          });
      });
      this.menu.append(syncBtn);
    }
    const cfgBtn = h(doc, "button", { class: "zpo-menu-opt" }, [
      h(doc, "span", { class: "zpo-menu-label", text: "⚙ 管理模型来源与设置…" }),
    ]);
    cfgBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closeMenu();
      (Zotero as any).ZoteroPi?.openSettings?.();
    });
    this.menu.append(cfgBtn);

    this.placeMenu(anchor, 240);
  }

  private openThinkingMenu(anchor: HTMLElement, curModel?: ModelInfo): void {
    const doc = this.doc;
    const s = getSettings();
    const labels: Record<string, string> = { off: "关闭", minimal: "极简", low: "低", medium: "中（默认）", high: "高", xhigh: "很高", max: "最大" };
    const levels = curModel?.thinkingLevels?.length
      ? ["off", ...curModel.thinkingLevels.filter((l) => l !== "off")]
      : ["off", "low", "medium", "high"];
    this.menu.textContent = "";
    this.menuKind = "thinking";
    for (const l of levels) {
      const btn = h(doc, "button", { class: `zpo-menu-opt${s.outlineThinking === l ? " selected" : ""}` }, [
        h(doc, "span", { class: "zpo-menu-label", text: labels[l] || l }),
      ]);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        saveSettings({ outlineThinking: l });
        globalEvents.emit({ type: "settings-changed" });
        this.closeMenu();
      });
      this.menu.append(btn);
    }
    this.placeMenu(anchor, 140);
  }

  // ------------------------------------------------------------------ render

  private render(state: OutlineState): void {
    const pk = this.ctx ? paperKey(this.ctx.ref) : "";
    const s = getSettings();
    this.colors = readingColors(s.readingColors);
    const models = listModels();
    const effId = s.outlineModel || s.quickModel;
    const curModel = models.find((m) => m.id === effId);
    const fixedEffort = !!curModel && curModel.thinkingLevels.length === 0;
    const hasRmBtn = !!getReadingModeButton(this.reader);
    const modelSig = `${s.outlineModel}|${s.quickModel}|${s.outlineThinking}|${state.status === "loading"}|${models.map((m) => `${m.id}:${m.thinkingLevels.join(",")}`).join(";")}`;
    const detail =
      state.status === "ready"
        ? state.outline.created
        : state.status === "loading"
          ? `${state.stage}|${state.rev || 0}|${state.thinking?.length || 0}`
          : state.status === "error"
            ? state.message
            : "";
    const dockSide = s.outlineSide === "right" ? "right" : "left";
    const key = `${pk}|${state.status}|${detail}|${modelSig}|${this.viewMode}|${hasRmBtn}|${dockSide}|${JSON.stringify(s.readingColors || {})}`;
    if (key === this.renderedKey) return;
    this.renderedKey = key;
    const doc = this.doc;
    const streaming = state.status === "loading";
    this.outline = state.status === "ready" ? state.outline : streaming ? state.partial || null : null;
    this.loadingSince = streaming ? state.started : 0;
    this.pill.setAttribute("data-state", state.status);
    this.pill.title = streaming ? "正在生成文章脉络…（点击展开）" : "展开文章脉络";
    const o = this.outline;
    const hasNodes = !!o?.sections.length;

    // Header: rebuilt only when its buttons / dock side change
    const headSig = `${pk}|${state.status}|${this.marksOn()}|${this.viewMode}|${hasRmBtn}|${dockSide}`;
    if (this.headSig !== headSig || !this.headEl) {
      this.headSig = headSig;
      const head = h(doc, "div", { class: "zpo-head" }, [
        h(doc, "span", { class: "zpo-logo" }, [logoMark(doc, 11)]),
        h(doc, "span", { class: "zpo-heading", text: "脉络" }),
      ]);
      head.style.cursor = "move";
      head.title = "拖动悬浮，靠近左右边缘停靠";
      head.addEventListener("pointerdown", e => this.startMove(e as PointerEvent));
      head.append(h(doc, "span", { class: "zpo-spacer" }));
      if (hasRmBtn) {
        const rmOn = this.viewMode === "sdt";
        const rmBtn = this.btn(
          "阅读",
          rmOn ? "已联动 Zotero 阅读模式（点击切回 PDF 原版视图）" : "切换至 Zotero 阅读模式（文章脉络将自动联动重排定位）",
          () => {
            if (this.reader) toggleReadingMode(this.reader);
          },
        );
        rmBtn.classList.add("zpo-btn-text", "zpo-btn-rm");
        rmBtn.setAttribute("data-on", String(rmOn));
        head.append(rmBtn);
      }
      if (state.status === "ready") {
        const on = this.marksOn();
        const t = this.btn("重点", on ? "隐藏文中所有重点块与重点句" : "在文中显示所有重点块（浅色底）与重点句", () => this.toggleMarks());
        t.classList.add("zpo-btn-text");
        t.setAttribute("data-on", String(on));
        t.classList.add("zpo-marks-toggle");
        head.append(t);
      }
      const nextSide = dockSide === "right" ? "left" : "right";
      const swap = this.btn(dockSide === "right" ? "⇤" : "⇥", nextSide === "right" ? "停靠到右侧" : "停靠到左侧", () => {
        saveSettings({ outlineSide: nextSide });
        this.layout();
        if (this.ctx) this.render(this.service.state(this.ctx.ref));
      });
      swap.setAttribute("aria-label", nextSide === "right" ? "停靠到右侧" : "停靠到左侧");
      head.append(swap);
      if (state.status === "ready") {
        const more = this.btn("⋯", "更多操作", () => this.openActions(more));
        more.setAttribute("aria-label", "脉络操作");
        head.append(more);
      }
      head.append(this.btn(dockSide === "right" ? "›" : "‹", "收起脉络", () => this.setExpanded(false)));
      this.headEl = head;
    }

    if (this.modelSig !== modelSig || !this.modelBarEl) {
      this.modelSig = modelSig;
      this.modelBarEl = this.buildModelBar(s.outlineModel, effId, s.outlineThinking, models, curModel, fixedEffort, streaming);
    }

    // Status line: one persistent element while generating, text updated in place
    let status: HTMLElement | null = null;
    if (streaming) {
      if (!this.progress || this.progress.key !== pk) {
        const cancel = h(doc, "button", { class: "zpo-link", text: "取消" });
        cancel.addEventListener("click", () => this.ctx && this.service.cancel(this.ctx.ref));
        const stage = h(doc, "span");
        const skeleton = h(doc, "div", { class: "zpo-skeleton" }, [1, 2, 3, 4, 5].map(() => h(doc, "div", { class: "zpo-skel-line" })));
        const el = h(doc, "div", { class: "zpo-status" }, [
          h(doc, "div", { class: "zpo-progress" }, [
            h(doc, "div", { class: "zpo-spinner" }),
            stage,
            h(doc, "span", { class: "zpo-elapsed", text: "0s" }),
            h(doc, "span", { class: "zpo-spacer" }),
            cancel,
          ]),
          skeleton,
        ]);
        this.progress = { key: pk, el, stage, skeleton };
      }
      const p = this.progress;
      if (p.stage.textContent !== state.stage) p.stage.textContent = state.stage || "正在分析…";
      p.el.classList.toggle("zpo-status-compact", hasNodes);
      // Placeholder lines only until there is something to show (thinking or nodes)
      p.skeleton.hidden = hasNodes || !!state.thinking;
      status = p.el;
    } else {
      this.progress = null;
      if (state.status === "error") {
        const retry = h(doc, "button", { class: "zpo-go", text: "重新生成文章脉络" });
        retry.addEventListener("click", () => this.ctx && this.service.generate(this.ctx.ref, true));
        status = h(doc, "div", { class: "zpo-status zpo-error" }, [h(doc, "div", { text: state.message }), retry]);
      } else if (state.status === "idle") {
        const go = h(doc, "button", { class: "zpo-go", text: "生成文章脉络" });
        go.addEventListener("click", () => this.ctx && this.service.generate(this.ctx.ref));
        status = h(doc, "div", { class: "zpo-status" }, [
          h(doc, "div", { text: "按主题梳理论文，点击引文回到原文。" }),
          go,
        ]);
      }
    }

    // Thinking window: while waiting for the first node only
    let think: HTMLElement | null = null;
    if (streaming && !hasNodes && state.thinking) {
      think = this.thinkBox(state.thinking);
    } else {
      this.think = null;
    }

    // One-line summary
    if (o?.oneLine) {
      if (!this.oneEl) this.oneEl = h(doc, "div", { class: "zpo-one" });
      if (this.oneEl.textContent !== o.oneLine) this.oneEl.textContent = o.oneLine;
    } else this.oneEl = null;

    // Tree: kept across updates so streamed nodes grow in place
    if (hasNodes) {
      if (this.treeKey !== pk || !this.tree) {
        this.rows.clear();
        this.body = h(doc, "div", { class: "zpo-body" });
        this.tree = h(doc, "div", { class: "zpo-tree" });
        this.body.append(this.tree);
        this.treeKey = pk;
      }
      this.reconcile(o!, streaming);
      this.body.classList.toggle("zpo-streaming", streaming);
    } else {
      this.rows.clear();
      this.tree = null;
      this.treeKey = "";
    }

    const parts = [this.headEl, this.modelBarEl, status, think, this.oneEl, hasNodes ? this.body : null].filter(Boolean) as HTMLElement[];
    this.setParts(parts);
    this.applyActive();
    if (o?.relations.length) this.win.requestAnimationFrame(() => this.drawArcs());
    this.syncMarks();
  }

  /** Put `parts` in order without detaching elements that are already in place (no restarts). */
  private setParts(parts: HTMLElement[]): void {
    const g = this.gutter;
    parts.forEach((p, i) => {
      if (g.children[i] !== p) g.insertBefore(p, g.children[i] || null);
    });
    while (g.children.length > parts.length) g.lastElementChild!.remove();
  }

  /** Fixed-height, collapsible window streaming the model's reasoning. */
  private thinkBox(text: string): HTMLElement {
    const doc = this.doc;
    if (!this.think) {
      const body = h(doc, "div", { class: "zpo-think-body" });
      const chevron = h(doc, "span", { class: "zpo-think-chevron", text: "›" });
      const headRow = h(doc, "div", { class: "zpo-think-head", title: "展开 / 收起思考过程" }, [
        h(doc, "span", { class: "zpo-think-dot" }),
        h(doc, "span", { text: "思考过程" }),
        h(doc, "span", { class: "zpo-spacer" }),
        chevron,
      ]);
      const el = h(doc, "div", { class: "zpo-think" }, [headRow, body]);
      el.classList.toggle("zpo-think-collapsed", !!getPref<boolean>("outlineThinkCollapsed"));
      headRow.addEventListener("click", () => {
        const collapsed = !el.classList.contains("zpo-think-collapsed");
        el.classList.toggle("zpo-think-collapsed", collapsed);
        setPref("outlineThinkCollapsed", collapsed);
        if (!collapsed) body.scrollTop = body.scrollHeight;
      });
      this.think = { el, body };
    }
    const { el, body } = this.think;
    // Follow the newest text unless the user scrolled up to read
    const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 8;
    if (body.textContent !== text) body.textContent = text;
    if (atBottom) body.scrollTop = body.scrollHeight;
    return el;
  }

  private expandedSet(): Set<string> {
    const key = this.ctx ? paperKey(this.ctx.ref) : "";
    let set = this.expanded.get(key);
    if (!set) {
      set = new Set();
      this.expanded.set(key, set);
    }
    return set;
  }

  /** Sync the tree DOM with the outline; new nodes get the grow animation while streaming. */
  private reconcile(o: PaperOutline, animate: boolean): void {
    this.nodeData.clear();
    for (const f of flattenOutline(o)) this.nodeData.set(f.node.id, f.node);
    const tree = this.tree!;
    tree.classList.toggle("zpo-has-arcs", o.relations.length > 0);
    this.reconcileList(tree, o.sections, 0, "", "", animate);
    let arcs = this.body.querySelector(".zpo-arcs");
    if (o.relations.length && !arcs) {
      arcs = this.doc.createElementNS(SVG_NS, "svg");
      arcs.setAttribute("class", "zpo-arcs");
      this.body.append(arcs);
    } else if (!o.relations.length && arcs) arcs.remove();
  }

  private reconcileList(container: HTMLElement, nodes: OutlineNode[], depth: number, prefix: string, sectionKey: string, animate: boolean): void {
    const pk = this.ctx ? paperKey(this.ctx.ref) : "";
    let seen = this.seen.get(pk);
    if (!seen) this.seen.set(pk, (seen = new Set()));
    nodes.forEach((n, i) => {
      const num = depth === 0 ? String(i + 1) : `${prefix}.${i + 1}`;
      const section = depth === 0 ? (n as OutlineSection).key : sectionKey;
      let el = this.rows.get(n.id);
      if (!el || el.parentElement !== container) {
        el?.remove();
        el = this.createNode(n.id, depth, section);
        // Sections start expanded the first time they appear
        if (depth === 0 && !seen!.has(n.id)) this.expandedSet().add(n.id);
        seen!.add(n.id);
        if (animate) {
          const grown = el;
          grown.classList.add("zpo-grow");
          grown.addEventListener("animationend", () => grown.classList.remove("zpo-grow"), { once: true });
        }
        this.rows.set(n.id, el);
      }
      if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
      this.updateNode(el, n, depth, num, section);
      const kids = el.querySelector(":scope > .zpo-children") as HTMLElement;
      this.reconcileList(kids, n.children, depth + 1, num, section, animate);
    });
    while (container.children.length > nodes.length) {
      const last = container.lastElementChild as HTMLElement;
      const id = last.getAttribute("data-id");
      if (id) this.rows.delete(id);
      last.remove();
    }
  }

  /** Static skeleton of a node; handlers read the latest data from nodeData. */
  private createNode(id: string, depth: number, section: string): HTMLElement {
    const doc = this.doc;
    const el = h(doc, "div", { class: `zpo-node zpo-d${depth}`, "data-id": id, "data-section": section });
    const twisty = h(doc, "span", { class: "zpo-twisty" });
    twisty.addEventListener("click", (e) => {
      e.stopPropagation();
      const n = this.nodeData.get(id);
      if (n?.children.length) this.setOpen(id, !this.expandedSet().has(id));
    });
    const title = h(doc, "div", { class: "zpo-title" }, [h(doc, "span", { class: "zpo-num" }), h(doc, "span", { class: "zpo-title-text" })]);
    const text = h(doc, "div", { class: "zpo-text" }, [title, h(doc, "div", { class: "zpo-sum", hidden: "true" }), h(doc, "div", { class: "zpo-anchors" }), h(doc, "div", { class: "zpo-rels" })]);
    const copy = this.btn("⧉", "复制此分支及原文", () => {
      const node = this.nodeData.get(id);
      if (this.outline && node) this.copy(copy, outlineToMarkdown(this.outline, true, node));
    });
    copy.classList.add("zpo-copy-branch");
    title.append(copy);
    const row = h(doc, "div", { class: "zpo-row" }, [twisty, text]);
    row.addEventListener("click", () => {
      const n = this.nodeData.get(id);
      if (!n) return;
      this.select(id);
      if (n.children.length && !this.expandedSet().has(id)) this.setOpen(id, true);
      const a = n.anchors.find((x) => x.quote || x.figure) || n.anchors[0];
      if (a) void this.jump(a, row, this.colorOf(id));
    });
    row.addEventListener("mouseenter", () => this.hoverArcs(id, true));
    row.addEventListener("mouseleave", () => this.hoverArcs(id, false));
    el.append(row, h(doc, "div", { class: "zpo-children" }));
    return el;
  }

  private updateNode(el: HTMLElement, n: OutlineNode, depth: number, num: string, section: string): void {
    const doc = this.doc;
    const hasKids = n.children.length > 0;
    el.classList.toggle("zpo-has-kids", hasKids);
    el.classList.toggle("zpo-open", this.expandedSet().has(n.id));
    if (depth === 0) el.style.setProperty("--sec", this.colors[SECTION_COLORS[section]] || "#6d5bd0");
    else if (section === "abstract" && depth === 1) el.style.setProperty("--role", this.colors[ROLE_COLORS[n.title]] || "#8a8f98");
    const row = el.firstElementChild as HTMLElement;
    const setText = (sel: string, v: string) => {
      const x = row.querySelector(sel) as HTMLElement;
      if (x.textContent !== v) x.textContent = v;
      return x;
    };
    setText(".zpo-twisty", hasKids ? "›" : "");
    setText(".zpo-num", depth < 2 ? num : "·");
    setText(".zpo-title-text", n.title);
    const title = row.querySelector(".zpo-title") as HTMLElement;
    let period = title.querySelector(".zpo-period") as HTMLElement | null;
    if (n.period) {
      if (!period) title.append((period = h(doc, "span", { class: "zpo-period" })));
      if (period.textContent !== n.period) period.textContent = n.period;
    } else period?.remove();
    const sum = row.querySelector(".zpo-sum") as HTMLElement;
    const sumText = n.summary && n.summary !== n.title ? n.summary : "";
    if (sum.textContent !== sumText) {
      if (sumText && sum.hidden) {
        sum.classList.add("zpo-sum-in");
        sum.addEventListener("animationend", () => sum.classList.remove("zpo-sum-in"), { once: true });
      }
      sum.textContent = sumText;
      sum.hidden = !sumText;
    }

    // Anchor chips and relation chips: rebuild only when they change
    const rels = this.relationsOf(n.id);
    const sig = JSON.stringify([n.anchors, rels.map((r) => [r.dir, r.type, r.partner.id, r.partner.title, r.label])]);
    if (el.getAttribute("data-sig") === sig) return;
    el.setAttribute("data-sig", sig);
    const chips = row.querySelector(".zpo-anchors") as HTMLElement;
    chips.textContent = "";
    for (const a of n.anchors) {
      const chip = h(doc, "span", { class: "zpo-chip", text: anchorLabel(a), title: a.quote ? `“${a.quote}”` : a.caption || `第 ${a.page} 页` });
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        this.select(n.id);
        void this.jump(a, row, this.colorOf(n.id));
      });
      chips.append(chip);
    }
    const box = row.querySelector(".zpo-rels") as HTMLElement;
    box.textContent = "";
    for (const r of rels) {
      const chip = h(doc, "span", { class: `zpo-rel zpo-rel-${r.type}`, text: `${r.dir === "out" ? "→" : "←"} ${RELATION_LABELS[r.type]} · ${r.partner.title}`, title: r.label || "" });
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        this.reveal(r.partner.id);
      });
      box.append(chip);
    }
  }

  private relationsOf(id: string) {
    const o = this.outline;
    if (!o?.relations.length) return [];
    const nodes = new Map(flattenOutline(o).map((f) => [f.node.id, f.node]));
    const out: { dir: "in" | "out"; type: keyof typeof RELATION_LABELS; label?: string; partner: OutlineNode }[] = [];
    for (const r of o.relations) {
      if (r.from === id && nodes.get(r.to)) out.push({ dir: "out", type: r.type, label: r.label, partner: nodes.get(r.to)! });
      else if (r.to === id && nodes.get(r.from)) out.push({ dir: "in", type: r.type, label: r.label, partner: nodes.get(r.from)! });
    }
    return out.slice(0, 4);
  }

  private setOpen(id: string, open: boolean): void {
    const set = this.expandedSet();
    if (open) set.add(id);
    else set.delete(id);
    this.rows.get(id)?.classList.toggle("zpo-open", open);
    this.drawArcs();
  }

  private toggleAll(): void {
    if (!this.outline) return;
    const set = this.expandedSet();
    const all = flattenOutline(this.outline).filter((f) => f.node.children.length);
    const anyClosed = all.some((f) => !set.has(f.node.id));
    for (const f of all) this.setOpen(f.node.id, anyClosed);
  }

  /** Expand ancestors, scroll the gutter to a node and flash it. */
  private reveal(id: string): void {
    const el = this.rows.get(id);
    if (!el) return;
    let p = el.parentElement;
    while (p && p !== this.body) {
      const pid = p.classList.contains("zpo-node") ? p.getAttribute("data-id") : null;
      if (pid) this.setOpen(pid, true);
      p = p.parentElement;
    }
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    el.classList.remove("zpo-flash");
    void el.offsetWidth;
    el.classList.add("zpo-flash");
    this.select(id);
  }

  private select(id: string): void {
    this.activeId = id;
    this.applyActive();
  }

  private applyActive(): void {
    for (const [id, el] of this.rows) el.classList.toggle("zpo-active", id === this.activeId);
  }

  // ------------------------------------------------------------------ reading position

  private updateReadingPosition(): void {
    if (!this.outline || (this.mode !== "docked" && this.mode !== "floating")) return;
    let page = -1;
    try {
      const sdt = getSdtView(this.reader);
      if (sdt && typeof sdt._getVisiblePageIndex === "function") {
        const idx = sdt._getVisiblePageIndex();
        if (typeof idx !== "number" || idx < 0) return;
        page = idx + 1;
      } else {
        const viewer = waive(waive(waive(waive(this.reader._internalReader)._primaryView)._iframeWindow).PDFViewerApplication.pdfViewer);
        page = viewer.currentPageNumber;
      }
    } catch {
      return;
    }
    if (page === this.lastPage) return;
    this.lastPage = page;
    // Section whose earliest anchor page is the latest one not after the current page
    let best: string | null = null;
    let bestPage = -1;
    for (const s of this.outline.sections) {
      const pages = flattenOutline({ ...this.outline, sections: [s] }).flatMap((f) => f.node.anchors.map((a) => a.page)).filter(Boolean);
      if (!pages.length) continue;
      const min = Math.min(...pages);
      if (min <= page && min >= bestPage) {
        bestPage = min;
        best = s.id;
      }
    }
    for (const s of this.outline.sections) this.rows.get(s.id)?.classList.toggle("zpo-reading", s.id === best);
  }

  // ------------------------------------------------------------------ survey relation arcs

  private visibleRow(id: string): HTMLElement | null {
    let el: HTMLElement | null = this.rows.get(id) || null;
    // Climb to the nearest ancestor whose row is visible (not inside a collapsed node)
    while (el) {
      let hidden = false;
      let p = el.parentElement;
      while (p && p !== this.body) {
        if (p.classList.contains("zpo-node") && !p.classList.contains("zpo-open")) hidden = true;
        p = p.parentElement;
      }
      if (!hidden) return el.querySelector(":scope > .zpo-row");
      el = el.parentElement?.closest(".zpo-node") as HTMLElement | null;
    }
    return null;
  }

  private drawArcs(): void {
    const arcs = this.body.querySelector(".zpo-arcs");
    if (!arcs || !this.outline) return;
    arcs.textContent = "";
    const height = this.body.scrollHeight;
    arcs.setAttribute("height", String(height));
    arcs.setAttribute("width", "22");
    const base = this.body.getBoundingClientRect().top - this.body.scrollTop;
    const lanes: number[] = [];
    for (const r of this.outline.relations) {
      const a = this.visibleRow(r.from);
      const b = this.visibleRow(r.to);
      if (!a || !b || a === b) continue;
      const y1 = a.getBoundingClientRect().top - base + 11;
      const y2 = b.getBoundingClientRect().top - base + 11;
      const span = Math.abs(y2 - y1);
      const lane = lanes.filter((l) => l > 0).length % 3;
      lanes.push(span);
      const d = Math.min(18, 6 + span / 40 + lane * 3);
      const path = this.doc.createElementNS(SVG_NS, "path");
      path.setAttribute("d", `M 21 ${y1} C ${21 - d} ${y1}, ${21 - d} ${y2}, 21 ${y2}`);
      path.setAttribute("class", `zpo-arc zpo-rel-${r.type}`);
      path.setAttribute("data-from", r.from);
      path.setAttribute("data-to", r.to);
      if (r.type === "contrasts") path.setAttribute("stroke-dasharray", "3 3");
      arcs.append(path);
      const dot = this.doc.createElementNS(SVG_NS, "circle");
      dot.setAttribute("cx", "21");
      dot.setAttribute("cy", String(y2));
      dot.setAttribute("r", "2");
      dot.setAttribute("class", `zpo-arc-dot zpo-rel-${r.type}`);
      dot.setAttribute("data-from", r.from);
      dot.setAttribute("data-to", r.to);
      arcs.append(dot);
    }
  }

  private hoverArcs(id: string, on: boolean): void {
    const arcs = this.body.querySelector(".zpo-arcs");
    if (!arcs) return;
    arcs.classList.toggle("zpo-focus", on);
    for (const el of Array.from(arcs.children)) {
      const hit = el.getAttribute("data-from") === id || el.getAttribute("data-to") === id;
      el.classList.toggle("zpo-hot", on && hit);
      if (on && hit) {
        const other = el.getAttribute("data-from") === id ? el.getAttribute("data-to") : el.getAttribute("data-from");
        if (other) this.rows.get(other)?.classList.add("zpo-related");
      }
    }
    if (!on) for (const el of this.rows.values()) el.classList.remove("zpo-related");
  }

  // ------------------------------------------------------------------ jump + guide

  /** Representative colour of a node: abstract roles by role, everything else by section. */
  private colorOf(id: string): string {
    const el = this.rows.get(id);
    const n = this.nodeData.get(id);
    const section = el?.getAttribute("data-section") || "";
    if (section === "abstract" && n && ROLE_COLORS[n.title]) return this.colors[ROLE_COLORS[n.title]];
    return this.colors[SECTION_COLORS[section]] || this.colors.purple;
  }

  private async jump(anchor: OutlineAnchor, rowEl: HTMLElement, color = this.colors.purple): Promise<void> {
    const reader = this.reader;
    if (!reader) return;
    const region = await resolveAnchor(reader, anchor);
    if (!region || reader !== this.reader) return;
    const g = this.geometry();
    if (!g) return;
    try {
      if (g.viewMode === "sdt" && g.sdt) {
        const irWin = waive(reader._iframeWindow);
        const sdtWin = waive(g.sdt._iframeWindow);
        const target = this.resolveSdtTarget(g.sdt, region);
        revealReadingBlock(target?.blockEl || null);
        showFormulaText(target?.blockEl || null);
        const rects = region.focus.length ? region.focus : region.box ? [region.box] : [];
        if (!region.isFigure && rects.length && typeof g.sdt.navigateToSelector === "function" && target?.nativeRange) {
          g.sdt.navigateToSelector(
            Components.utils.cloneInto({ pageIndex: region.pageIndex, rects }, irWin),
            Components.utils.cloneInto({ block: "center", behavior: "smooth", ifNeeded: false }, irWin),
          );
        } else if (target?.focusRange) {
          const sc: any = target.focusRange.startContainer;
          const focusEl: any = sc?.nodeType === 1 ? sc : sc?.parentElement;
          if (focusEl && typeof focusEl.scrollIntoView === "function") {
            focusEl.scrollIntoView(Components.utils.cloneInto({ block: "center", behavior: "smooth" }, sdtWin));
          } else if (target.blockEl && typeof (target.blockEl as any).scrollIntoView === "function") {
            (target.blockEl as any).scrollIntoView(Components.utils.cloneInto({ block: "center", behavior: "smooth" }, sdtWin));
          }
        } else if (target?.blockEl && typeof (target.blockEl as any).scrollIntoView === "function") {
          (target.blockEl as any).scrollIntoView(
            Components.utils.cloneInto({ block: target.pageFallback ? "start" : "center", behavior: "smooth" }, sdtWin),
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
            Components.utils.cloneInto({ pageIndex: region.pageIndex, rects: [region.box] }, viewWin),
            Components.utils.cloneInto({ block: "center" }, viewWin),
          );
        } else {
          waive(g.app.pdfViewer).scrollPageIntoView(Components.utils.cloneInto({ pageNumber: region.pageIndex + 1 }, viewWin));
        }
      }
    } catch (e) {
      Zotero.logError(e);
      return;
    }
    this.showGuide(region, rowEl, color);
  }

  private cancelGuide(): void {
    if (!this.guide) return;
    this.win.cancelAnimationFrame(this.guide.raf);
    this.guideSvg.textContent = "";
    if (this.popTarget === this.guide) {
      this.hidePop(true);
      this.popTarget = null;
    }
    this.guide = null;
  }

  // ------------------------------------------------------------------ all key passages

  private marksOn(): boolean {
    return !!getPref<boolean>("outlineMarksVisible");
  }

  private toggleMarks(): void {
    setPref("outlineMarksVisible", !this.marksOn());
    this.headSig = ""; // refresh the toggle button state
    this.renderedKey = "";
    if (this.ctx) this.render(this.service.state(this.ctx.ref));
  }

  /** Show / update / remove the marks layer to match the toggle and the current outline. */
  private syncMarks(): void {
    const o = this.outline;
    const ready = !!this.ctx && !!o && this.service.state(this.ctx.ref).status === "ready";
    if (!ready || !this.marksOn() || !this.reader) {
      this.removeMarks();
      return;
    }
    const key = `${paperKey(this.ctx!.ref)}|${o!.created}|${this.viewMode}|${JSON.stringify(this.colors)}`;
    if (this.marks?.key === key) return;
    this.removeMarks();
    void this.buildMarks(key, o!);
  }

  private removeMarks(): void {
    this.marksToken++;
    if (!this.marks) return;
    this.win.cancelAnimationFrame(this.marks.raf);
    if (this.popTarget && this.marks.items.includes(this.popTarget as MarkItem)) {
      this.hidePop(true);
      this.popTarget = null;
    }
    this.marks.svg.remove();
    this.marks = null;
  }

  /** 只合并重复绘制，保留每个重点的反查关联。 */
  private async buildMarks(key: string, o: PaperOutline): Promise<void> {
    const token = ++this.marksToken;
    const reader = this.reader;
    const found: { region: AnchorRegion; color: string; nodeId: string }[] = [];
    let total = 0, exact = 0;
    const sdt = getSdtView(reader);
    let ambiguous = 0;
    let fallback = 0;
    for (const f of flattenOutline(o)) {
      const chips = this.rows.get(f.node.id)?.querySelectorAll(".zpo-chip");
      for (const [index, a] of f.node.anchors.entries()) {
        total++;
        const describe = (status: string) => chips?.[index]?.setAttribute("title", [status, a.quote || a.caption, "第 " + a.page + " 页"].filter(Boolean).join(" · "));
        describe("未定位，缺少引文或图号");
        if (!a.quote && !a.figure) continue;
        const region = await resolveAnchor(reader, a);
        if (token !== this.marksToken || reader !== this.reader) return;
        if (!region) {
          describe("未定位，未匹配原文或页码");
          continue;
        }
        if (region.ambiguous) {
          ambiguous++;
          describe("未定位，同页有多处相同引文");
          continue;
        }
        const target = sdt ? this.resolveSdtTarget(sdt, region) : null;
        if (sdt ? !target || target.pageFallback : !region.box) {
          if (sdt && target?.pageFallback) {
            fallback++;
            describe("未定位，仅回退到来源页首");
          } else {
            describe("未定位，未匹配原文或页码");
          }
          continue;
        }
        if (sdt ? target?.focusRange : region.focus.length) {
          exact++;
          describe("已定位");
        } else describe("近似定位，仅匹配到图表或段落");
        found.push({ region, color: this.colorOf(f.node.id), nodeId: f.node.id });
      }
    }
    if (token !== this.marksToken) return;
    const toggle = this.headEl?.querySelector(".zpo-marks-toggle");
    if (toggle) {
      const reasons = [
        ambiguous ? `重复 ${ambiguous}` : "",
        fallback ? `页首回退 ${fallback}` : "",
      ].filter(Boolean);
      const unlocated = total - found.length;
      toggle.textContent = "重点 " + found.length + "/" + total;
      toggle.setAttribute(
        "title",
        "已定位 " + exact + " · 近似 " + (found.length - exact) + " · 未定位 " + unlocated +
          (reasons.length ? `（${reasons.join("，")}）` : "（缺少坐标或未匹配原文）"),
      );
    }
    const doc = this.doc;
    const mk = (tag: string, attrs: Record<string, string> = {}) => makeSvgEl(doc, tag, attrs);
    const svg = mk("svg", { class: "zpo-marks" }) as SVGSVGElement;
    const clipId = "zpo-marks-clip";
    const clip = mk("rect");
    const cp = mk("clipPath", { id: clipId });
    cp.append(clip);
    const defs = mk("defs");
    defs.append(cp);
    const holes = mk("mask", { id: "zpo-marks-holes", maskUnits: "userSpaceOnUse" });
    defs.append(holes);
    const layer = mk("g", { "clip-path": `url(#${clipId})`, mask: "url(#zpo-marks-holes)" });
    svg.append(defs, layer);
    const items: MarkItem[] = found.map((f) => {
      const g = mk("g", { class: "zpo-mark-item" });
      g.style.setProperty("--zpo-guide", f.color);
      const box = mk("rect", { class: "zpo-mark-block", rx: "4", ry: "4" });
      const focus = f.region.focus.map(() => mk("rect", { class: "zpo-mark-focus", rx: "2", ry: "2" }));
      const lines = f.region.focus.map(() => mk("line", { class: "zpo-mark-line" }));
      g.append(box, ...focus, ...lines);
      layer.append(g);
      return { ...f, box: null, focus: [], els: { box, focus, lines } };
    });
    // Under the jump guide so a fresh jump stays on top
    this.root.insertBefore(svg, this.guideSvg);
    this.marks = { key, items, svg, clip, raf: 0, sig: "" };
    const frame = () => {
      const m = this.marks;
      if (!m || m.svg !== svg) return;
      m.raf = this.win.requestAnimationFrame(frame);
      const sig = this.viewSignature();
      if (sig === m.sig) return;
      m.sig = sig;
      const g = this.geometry();
      svg.style.display = g && this.mode !== "none" ? "" : "none";
      if (!g) return;
      clip.setAttribute("x", String(g.view.left));
      clip.setAttribute("y", String(g.view.top));
      clip.setAttribute("width", String(Math.max(0, g.view.right - g.view.left)));
      clip.setAttribute("height", String(Math.max(0, g.view.bottom - g.view.top)));
      this.fillHoles(holes);
      const painted = new Set<string>();
      for (const it of m.items) {
        const resolved = this.resolveOverlayBoxes(g, it.region);
        const b = resolved.box;
        // Skip pages / blocks far outside the view
        const near = !!b && b.bottom > g.view.top - 400 && b.top < g.view.bottom + 400;
        (it.els.box.parentNode as SVGElement).style.display = near ? "" : "none";
        it.box = near ? b : null;
        it.focus = [];
        if (!near || !b) continue;
        const signature = [b.left, b.top, b.right, b.bottom].join(",");
        it.els.box.style.display = painted.has(signature) ? "none" : "";
        painted.add(signature);
        const pad = 3;
        it.els.box.setAttribute("x", String(b.left - pad));
        it.els.box.setAttribute("y", String(b.top - pad));
        it.els.box.setAttribute("width", String(b.right - b.left + pad * 2));
        it.els.box.setAttribute("height", String(b.bottom - b.top + pad * 2));
        const parentGroup = it.els.box.parentNode as SVGElement;
        const focusBoxes = resolved.focus;
        while (it.els.focus.length < focusBoxes.length) {
          const rf = mk("rect", { class: "zpo-mark-focus", rx: "2", ry: "2" });
          const ln = mk("line", { class: "zpo-mark-line" });
          it.els.focus.push(rf);
          it.els.lines.push(ln);
          parentGroup.append(rf, ln);
        }
        focusBoxes.forEach((fb, i) => {
          it.focus.push(fb);
          const f = it.els.focus[i];
          const lineKey = ["line", fb.left, fb.top, fb.right, fb.bottom].join(",");
          const duplicate = painted.has(lineKey);
          painted.add(lineKey);
          f.style.display = duplicate ? "none" : "";
          f.setAttribute("x", String(fb.left - 1.5));
          f.setAttribute("y", String(fb.top - 1));
          f.setAttribute("width", String(fb.right - fb.left + 3));
          f.setAttribute("height", String(fb.bottom - fb.top + 2));
          const l = it.els.lines[i];
          l.style.display = duplicate ? "none" : "";
          l.setAttribute("x1", String(fb.left));
          l.setAttribute("x2", String(fb.right));
          l.setAttribute("y1", String(fb.bottom + 1.5));
          l.setAttribute("y2", String(fb.bottom + 1.5));
        });
        for (let i = focusBoxes.length; i < it.els.focus.length; i++) {
          it.els.focus[i].style.display = "none";
          it.els.lines[i].style.display = "none";
        }
      }
      if (this.popOpen && this.popTarget && m.items.includes(this.popTarget as MarkItem)) this.placePop();
    };
    this.marks.raf = this.win.requestAnimationFrame(frame);
  }

  private regionKey(region: AnchorRegion): string {
    return `${region.pageIndex}|${region.isFigure ? "F" : "T"}|${region.box ? region.box.join(",") : ""}|${region.focus[0]?.join(",") || ""}|${(region.text || region.query || "")}`;
  }

  /**
   * Resolve an AnchorRegion into live DOM targets inside Reading Mode (SDTView):
   * Tier 1: Zotero's native PDFPositionMapper via `sdt.toDisplayedRange`
   * Tier 2a: Structure tree rect-overlap lookup (`findSdtBlockForRect`) -> `[data-ref-path]`
   * Tier 2b: Normalized quote text scan over candidate blocks on `pageIndex`
   * Tier 3: Page start block (`sdt._getPageStartElement`)
   */
  private resolveSdtTarget(sdt: any, region: AnchorRegion): SdtTarget | null {
    const key = this.regionKey(region);
    let cache = this.sdtTargetCache.get(sdt);
    if (!cache) this.sdtTargetCache.set(sdt, (cache = new Map()));
    const hit = cache.get(key);
    if (hit && ((hit.blockEl as any)?.isConnected || hit.focusRange?.startContainer?.isConnected)) {
      return hit;
    }
    try {
      const irWin = waive(this.reader?._iframeWindow);
      const sdtDoc: Document | undefined = waive(sdt?._iframeDocument);
      if (!irWin || !sdtDoc) return null;

      const quote = region.query || region.text || "";
      let approximate: Element | null = null;
      // Tier 1: native mapper
      const rects = region.focus.length ? region.focus : region.box ? [region.box] : [];
      if (rects.length && typeof sdt.toDisplayedRange === "function") {
        try {
          const range: Range | null = sdt.toDisplayedRange(
            Components.utils.cloneInto({ pageIndex: region.pageIndex, rects }, irWin),
          );
          if (range?.startContainer && (range.startContainer as any).isConnected) {
            const sc: any = range.startContainer;
            const startEl: Element | null = sc.nodeType === 1 ? sc : sc.parentElement;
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
          // fall through to Tier 2
        }
      }


      // Tier 2a: SDT structure tree rect-overlap (essential for figures, tables, crops)
      if (region.box && sdt._structure) {
        const refPath = findSdtBlockForRect(sdt._structure, region.pageIndex, region.box, !!region.isFigure);
        if (refPath) {
          const el = sdtDoc.querySelector(`[data-ref-path="${refPath}"]`);
          if (el && (el as any).isConnected) {
            const focusRange = !region.isFigure && quote ? findDomRangeInElement(sdtDoc, el, quote) : null;
            if (region.isFigure || focusRange || !quote) {
              const res: SdtTarget = { blockEl: el, focusRange };
              cache.set(key, res);
              return res;
            }
            approximate = el;
          }
        }
      }

      // Tier 2b: DOM text scan across page candidate blocks
      if (!region.ambiguous && !region.isFigure && quote) {
        const candidates = getPageCandidateBlocks(sdt, sdtDoc, region.pageIndex);
        for (const [index, block] of candidates.entries()) {
          const focusRange = findDomRangeInElement(sdtDoc, block, quote, candidates.slice(index + 1, index + 4));
          if (focusRange) {
            const res: SdtTarget = { blockEl: block, focusRange };
            cache.set(key, res);
            return res;
          }
        }
      }

      if (approximate) {
        const res = { blockEl: approximate, focusRange: null };
        cache.set(key, res);
        return res;
      }
      // Tier 3: Page start element fallback
      const pageEl: Element | null = typeof sdt._getPageStartElement === "function" ? sdt._getPageStartElement(region.pageIndex) : null;
      if (pageEl && (pageEl as any).isConnected) {
        const res: SdtTarget = { blockEl: pageEl, focusRange: null, pageFallback: true };
        cache.set(key, res);
        return res;
      }
    } catch {
      // ignore SDT resolution errors
    }
    return null;
  }

  /** Map an AnchorRegion into main-window overlay coordinates for either PDF or Reading Mode. */
  private resolveOverlayBoxes(g: Geometry, region: AnchorRegion): { box: Box | null; focus: Box[]; exact: boolean } {
    if (g.viewMode === "sdt" && g.sdt) {
      const target = this.resolveSdtTarget(g.sdt, region);
      if (!target) return { box: null, focus: [], exact: false };
      const sx = this.vo.sx || 1;
      const sy = this.vo.sy || 1;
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
          const part = target.blockEl.closest("[data-coread-replaced]")?.getAttribute("data-coread-part");
          const figure = part && target.blockEl.ownerDocument.getElementById("coread-formula-" + part)?.parentElement;
          const r = (figure || target.blockEl).getBoundingClientRect();
          if (r.width > 1 && r.height > 1) {
            box = { left: g.ox + r.left * sx, top: g.oy + r.top * sy, right: g.ox + r.right * sx, bottom: g.oy + r.bottom * sy };
          }
        } catch {
          box = null;
        }
      }
      if (focus.length) {
        box = focus.reduce(
          (acc, b) => ({
            left: Math.min(acc.left, b.left),
            top: Math.min(acc.top, b.top),
            right: Math.max(acc.right, b.right),
            bottom: Math.max(acc.bottom, b.bottom),
          }),
          { ...(box || focus[0]) },
        );
      }
      return { box, focus, exact: !target.pageFallback };
    }
    const box = this.regionBox(g, region, region.box);
    const focus = region.focus
      .map((r) => this.regionBox(g, region, r))
      .filter((b): b is Box => !!b);
    return { box, focus, exact: !!region.box };
  }

  /** Box of a region in main-window coordinates (null if its page isn't laid out). */
  private regionBox(g: Geometry, region: AnchorRegion, rect: number[] | null): Box | null {
    if (g.viewMode !== "pdf" || !g.app) return null;
    try {
      const page = waive(waive(g.app.pdfViewer)._pages?.[region.pageIndex] ?? waive(g.app.pdfViewer).getPageView(region.pageIndex));
      const div = waive(page.div);
      const D = div.getBoundingClientRect();
      if (!rect) return { left: g.ox + D.left, top: g.oy + D.top, right: g.ox + D.right, bottom: g.oy + D.bottom };
      const vp = waive(page.viewport);
      const p1 = Array.from(waive(vp.convertToViewportPoint(rect[0], rect[1])) as number[]);
      const p2 = Array.from(waive(vp.convertToViewportPoint(rect[2], rect[3])) as number[]);
      return {
        left: g.ox + D.left + Math.min(p1[0], p2[0]),
        top: g.oy + D.top + Math.min(p1[1], p2[1]),
        right: g.ox + D.left + Math.max(p1[0], p2[0]),
        bottom: g.oy + D.top + Math.max(p1[1], p2[1]),
      };
    } catch {
      return null;
    }
  }

  /** Cheap fingerprint of everything that moves the highlight (scroll, zoom, layout). */
  private viewSignature(): string {
    try {
      const f = (this.reader._iframe as Element).getBoundingClientRect();
      const sdt = getSdtView(this.reader);
      if (sdt) {
        const w = waive(sdt._iframeWindow);
        const d = waive(sdt._iframeDocument);
        if (!w || !d) return "";
        return `sdt|${this.guideModeRev}|${Math.round(w.scrollY)}|${Math.round(w.scrollX)}|${w.innerWidth}|${w.innerHeight}|${sdt.scale || 1}|${d.body?.scrollHeight || 0}|${Math.round(f.left)}|${Math.round(f.top)}|${Math.round(f.width)}|${this.popupSig}`;
      }
      const pv = waive(waive(this.reader._internalReader)._primaryView);
      const viewer = waive(waive(waive(pv._iframeWindow).PDFViewerApplication).pdfViewer);
      const c = waive(viewer.container);
      return `pdf|${this.guideModeRev}|${c.scrollTop}|${c.scrollLeft}|${c.clientWidth}|${c.clientHeight}|${viewer.currentScale}|${f.left}|${f.top}|${f.width}|${this.popupSig}`;
    } catch {
      return "";
    }
  }

  /**
   * Highlight the jump target: a soft box around the paragraph / figure with the key sentence
   * marked (tint + underline), plus a connector from the outline node that fades after a few
   * seconds. The highlight itself stays until the user clicks elsewhere in the paper.
   */
  private showGuide(region: AnchorRegion, from: HTMLElement, color: string): void {
    this.cancelGuide();
    const doc = this.doc;
    const svg = this.guideSvg;
    svg.textContent = "";
    const mk = (tag: string, attrs: Record<string, string> = {}) => makeSvgEl(doc, tag, attrs);
    const clipId = "zpo-guide-clip";
    const defs = mk("defs", {});
    const clip = mk("clipPath", { id: clipId });
    const clipRect = mk("rect", {});
    clip.append(clipRect);
    defs.append(clip);
    const holes = mk("mask", { id: "zpo-guide-holes", maskUnits: "userSpaceOnUse" });
    defs.append(holes);
    const group = mk("g", { "clip-path": `url(#${clipId})`, mask: "url(#zpo-guide-holes)" });
    group.style.setProperty("--zpo-guide", color);
    const box = mk("rect", { class: "zpo-guide-box", rx: "6", ry: "6" });
    const focusRects = region.focus;
    const focus = focusRects.map(() => mk("rect", { class: "zpo-guide-focus", rx: "2", ry: "2" }));
    const marks = focusRects.map(() => mk("line", { class: "zpo-guide-mark" }));
    const path = mk("path", { class: "zpo-guide-line" });
    const dot = mk("circle", { class: "zpo-guide-dot", r: "3" });
    const start = mk("circle", { class: "zpo-guide-start", r: "2.5" });
    group.append(box, ...focus, ...marks, path, dot, start);
    svg.append(defs, group);

    const LINE_HOLD = 2600;
    const FADE = 800;
    const guide: Guide = { nodeId: from.closest(".zpo-node")?.getAttribute("data-id") || "", region, color, raf: 0, box: null, focus: [], ox: 0, oy: 0 };
    this.guide = guide;
    const t0 = this.win.performance.now();
    let sig = "";
    let lineGone = false;

    const frame = () => {
      if (this.guide !== guide) return;
      guide.raf = this.win.requestAnimationFrame(frame);
      const t = this.win.performance.now() - t0;
      const animating = t < LINE_HOLD + FADE + 50;
      // Once the connector is gone, only recompute when the view actually moved
      if (!animating) {
        const next = this.viewSignature();
        if (next === sig && lineGone) return;
        sig = next;
      }
      const g = this.geometry();
      const resolved = g ? this.resolveOverlayBoxes(g, region) : null;
      const target = resolved?.box || null;
      if (!g || !resolved || !target) return;
      guide.ox = g.ox;
      guide.oy = g.oy;
      this.fillHoles(holes);
      clipRect.setAttribute("x", String(g.hostLeft));
      clipRect.setAttribute("y", String(g.view.top));
      clipRect.setAttribute("width", String(Math.max(0, g.view.right - g.hostLeft)));
      clipRect.setAttribute("height", String(Math.max(0, g.view.bottom - g.view.top)));

      const appear = String(Math.min(1, t / 220));
      const pad = resolved.exact ? 5 : 0;
      const bx = target.left - pad;
      const by = target.top - pad;
      const bw = target.right - target.left + pad * 2;
      const bh = resolved.exact ? target.bottom - target.top + pad * 2 : Math.min(60, target.bottom - target.top);
      box.setAttribute("x", String(bx));
      box.setAttribute("y", String(by));
      box.setAttribute("width", String(bw));
      box.setAttribute("height", String(bh));
      box.style.opacity = appear;
      guide.box = { left: bx, top: by, right: bx + bw, bottom: by + bh };
      guide.focus = [];
      const focusBoxes = resolved.focus;
      while (focus.length < focusBoxes.length) {
        const rf = mk("rect", { class: "zpo-guide-focus", rx: "2", ry: "2" });
        const ln = mk("line", { class: "zpo-guide-mark" });
        focus.push(rf);
        marks.push(ln);
        group.insertBefore(rf, path);
        group.insertBefore(ln, path);
      }
      focusBoxes.forEach((fb, i) => {
        guide.focus.push(fb);
        focus[i].style.display = "";
        focus[i].setAttribute("x", String(fb.left - 2));
        focus[i].setAttribute("y", String(fb.top - 1.5));
        focus[i].setAttribute("width", String(fb.right - fb.left + 4));
        focus[i].setAttribute("height", String(fb.bottom - fb.top + 3));
        focus[i].style.opacity = appear;
        marks[i].style.display = "";
        marks[i].setAttribute("x1", String(fb.left - 1));
        marks[i].setAttribute("x2", String(fb.right + 1));
        marks[i].setAttribute("y1", String(fb.bottom + 2));
        marks[i].setAttribute("y2", String(fb.bottom + 2));
        marks[i].style.opacity = appear;
      });
      for (let i = focusBoxes.length; i < focus.length; i++) {
        focus[i].style.display = "none";
        marks[i].style.display = "none";
      }
      if (this.popOpen) this.placePop();

      if (lineGone) return;
      const lo = t < 220 ? t / 220 : t < LINE_HOLD ? 1 : Math.max(0, 1 - (t - LINE_HOLD) / FADE);
      if (lo <= 0) {
        lineGone = true;
        path.remove();
        dot.remove();
        start.remove();
        return;
      }
      const fr = from.getBoundingClientRect();
      const { sx, sy, ex, ey, d } = guideConnectorPath(fr, { x: bx, y: by, w: bw, h: bh }, g.view);
      path.setAttribute("d", d);
      const draw = Math.min(1, t / 420);
      if (draw < 1) {
        const len = (path as any).getTotalLength?.() || Math.hypot(ex - sx, ey - sy);
        path.setAttribute("stroke-dasharray", `${len} ${len}`);
        path.setAttribute("stroke-dashoffset", String(len * (1 - draw)));
      } else if (path.hasAttribute("stroke-dasharray")) {
        path.removeAttribute("stroke-dasharray");
        path.removeAttribute("stroke-dashoffset");
      }
      path.style.opacity = String(lo);
      start.setAttribute("cx", String(sx));
      start.setAttribute("cy", String(sy));
      start.style.opacity = String(lo);
      dot.setAttribute("cx", String(ex));
      dot.setAttribute("cy", String(ey));
      dot.style.opacity = draw >= 1 ? String(lo) : "0";
    };
    guide.raf = this.win.requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------------ viewer events

  /** Keep listeners on the active viewer window (PDF or Reading Mode SDTView) of the current reader. */
  private syncViewerListeners(): void {
    let win: any = null;
    try {
      const sdt = getSdtView(this.reader);
      const raw = sdt ? waive(sdt._iframeWindow) : waive(waive(waive(this.reader?._internalReader)?._primaryView)?._iframeWindow);
      win = raw ? Components.utils.unwaiveXrays(raw) : null;
    } catch {
      win = null;
    }
    this.syncReaderObserver();
    if (win === this.viewerWin) return;
    this.detachViewer();
    if (!win) return;
    this.viewerWin = win;
    win.addEventListener("pointerdown", this.onViewerDown, true);
    win.addEventListener("mousemove", this.onViewerMove, true);
    win.addEventListener("resize", this.onViewerResize);
    this.lastViewW = 0;
    this.keepViewport();
  }

  private detachViewer(): void {
    const win = this.viewerWin;
    this.viewerWin = null;
    if (!win) return;
    try {
      win.removeEventListener("pointerdown", this.onViewerDown, true);
      win.removeEventListener("mousemove", this.onViewerMove, true);
      win.removeEventListener("resize", this.onViewerResize);
    } catch {
      // window already gone
    }
  }

  // ------------------------------------------------------------------ yield to Zotero's popups

  /** Watch the reader document so we notice Zotero's popups as soon as they open / close. */
  private syncReaderObserver(): void {
    let doc: any = null;
    try {
      doc = this.reader?._iframeWindow?.document || null;
    } catch {
      doc = null;
    }
    if (this.readerObs?.doc === doc) return;
    try {
      this.readerObs?.mo.disconnect();
    } catch {
      // gone
    }
    this.readerObs = null;
    if (!doc?.body) {
      this.updatePopups();
      return;
    }
    const mo = new doc.defaultView.MutationObserver(() => this.schedulePopupCheck());
    mo.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
    this.readerObs = { doc, mo };
    this.updatePopups();
  }

  private schedulePopupCheck(): void {
    if (this.popupRaf) return;
    this.popupRaf = this.win.requestAnimationFrame(() => {
      this.popupRaf = 0;
      this.syncViewMode(true);
      this.updatePopups();
    });
  }

  /**
   * Our layers sit above the reader, so they would cover its popups. Instead of hiding, the
   * navigator (and its tab, resize handle, our action bar) gets a hole cut where a popup is:
   * the popup appears in front of it and receives the clicks, the rest stays usable. Page
   * marks leave a hole there too.
   */
  private updatePopups(): void {
    const boxes: Box[] = [];
    try {
      const doc = this.readerObs?.doc;
      const frame = this.reader?._iframe as Element | undefined;
      if (doc && frame && this.mode !== "none") {
        const R = frame.getBoundingClientRect();
        for (const p of Array.from(doc.querySelectorAll(".view-popup, .dialog-popup-overlay, .appearance-popup")) as Element[]) {
          const r = p.getBoundingClientRect();
          if (r.width < 4 || r.height < 4) continue;
          boxes.push({ left: R.left + r.left, top: R.top + r.top, right: R.left + r.right, bottom: R.top + r.bottom });
        }
      }
    } catch {
      // reader closing
    }
    const sig = boxes.map((b) => `${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.right)},${Math.round(b.bottom)}`).join(";");
    // Our own elements move / resize too, so their geometry is part of the check
    const els = [this.gutter, this.resizer, this.pill, this.pop];
    const elSig = els.map((el) => (el.hidden ? "-" : rectSig(el.getBoundingClientRect()))).join(";");
    if (sig === this.popupSig && elSig === this.holeSig) return;
    this.popupSig = sig;
    this.holeSig = elSig;
    this.popupBoxes = boxes;
    for (const el of els) cutHoles(el, el.hidden ? [] : boxes);
  }

  /** Cut the reader popups out of a mask (white = draw, black = hole). */
  private fillHoles(mask: SVGElement): void {
    const NS = SVG_NS;
    const sig = this.popupSig;
    if (mask.getAttribute("data-sig") === sig && mask.firstChild) return;
    mask.setAttribute("data-sig", sig);
    mask.textContent = "";
    const all = this.doc.createElementNS(NS, "rect");
    for (const [k, v] of Object.entries({ x: "-10000", y: "-10000", width: "30000", height: "30000", fill: "white" })) all.setAttribute(k, v);
    mask.append(all);
    for (const b of this.popupBoxes) {
      const r = this.doc.createElementNS(NS, "rect");
      for (const [k, v] of Object.entries({ x: String(b.left - 4), y: String(b.top - 4), width: String(b.right - b.left + 8), height: String(b.bottom - b.top + 8), rx: "8", fill: "black" })) r.setAttribute(k, v);
      mask.append(r);
    }
  }

  private inside(b: Box | null, x: number, y: number, m = 0): boolean {
    return !!b && x >= b.left - m && x <= b.right + m && y >= b.top - m && y <= b.bottom + m;
  }

  /** Clicking anywhere in the paper outside the highlighted block dismisses the highlight. */
  private onViewerDown = (e: PointerEvent) => {
    this.closeMenu();
    const x = this.vo.ox + e.clientX * this.vo.sx;
    const y = this.vo.oy + e.clientY * this.vo.sy;
    // Clicking a key sentence of the marks layer points to its node in the outline
    const hits = this.marks?.items.filter(it => it.focus.some(b => this.inside(b, x, y, 2)));
    if (hits?.length) {
      const ids = [...new Set(hits.map(it => it.nodeId))];
      this.reveal(ids[(ids.indexOf(this.activeId || "") + 1) % ids.length]);
    }
    const gd = this.guide;
    if (gd && !this.inside(gd.box, x, y, 4)) this.cancelGuide();
  };

  /** Hovering a key sentence (jump highlight or marks layer) offers quick actions. */
  private onViewerMove = (e: MouseEvent) => {
    const x = this.vo.ox + e.clientX * this.vo.sx;
    const y = this.vo.oy + e.clientY * this.vo.sy;
    const over = (t: PopTarget | null | undefined) => !!t && !!(t.region.text || t.region.query) && t.focus.some((b) => this.inside(b, x, y, 3));
    let target: PopTarget | null = null;
    if (over(this.guide)) target = this.guide;
    else target = this.marks?.items.find(it => it.nodeId === this.activeId && over(it))
      || this.marks?.items.find(it => over(it)) || null;
    if (target) {
      if (this.popOpen && this.popTarget !== target) this.hidePop(true);
      this.popTarget = target;
      this.showPop();
    } else if (this.popOpen) this.hidePop(false);
  };

  private onViewerResize = () => {
    if (this.resizeRaf) return;
    this.resizeRaf = this.win.requestAnimationFrame(() => {
      this.resizeRaf = 0;
      this.layout();
    });
  };

  // ------------------------------------------------------------------ keep the paper fitted

  /**
   * When the reading area changes width (outline column, chat panel, window), scale the paper
   * with it: fit modes (page width / auto) are re-fitted by pdf.js itself; a fixed zoom is
   * scaled proportionally but never beyond page width, so lines are never cut off. The point
   * at the vertical centre of the view stays at the centre and the page stays horizontally centred.
   */
  private keepViewport(): void {
    if (isReadingModeEnabled(this.reader)) return;
    try {
      const pv = waive(waive(this.reader?._internalReader)?._primaryView);
      const viewer = waive(waive(waive(pv?._iframeWindow)?.PDFViewerApplication)?.pdfViewer);
      if (!viewer?.pagesCount) return;
      const c = waive(viewer.container);
      const w = c.clientWidth;
      if (!w) return;
      if (this.lastViewReader !== this.reader || !this.lastViewW) {
        this.lastViewReader = this.reader;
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
      const fit = (w - 40) / widthAt1; // same padding pdf.js uses for "page width"
      const next = Math.max(0.25, Math.min(fit, cur * ratio, 8));
      if (Math.abs(next - cur) < 0.004) return;
      // Remember the PDF point at the vertical centre of the view
      const cy = c.scrollTop + c.clientHeight / 2;
      let anchor: { idx: number; y: number } | null = null;
      for (let i = 0; i < viewer.pagesCount; i++) {
        const div = waive(waive(viewer.getPageView(i)).div);
        if (cy >= div.offsetTop && cy < div.offsetTop + div.offsetHeight) {
          const pt = Array.from(waive(waive(waive(viewer.getPageView(i)).viewport).convertToPdfPoint(0, cy - div.offsetTop)) as number[]);
          anchor = { idx: i, y: pt[1] };
          break;
        }
      }
      viewer.currentScale = next;
      if (anchor) {
        const pv2 = waive(viewer.getPageView(anchor.idx));
        const vy = (Array.from(waive(waive(pv2.viewport).convertToViewportPoint(0, anchor.y)) as number[]))[1];
        c.scrollTop = waive(pv2.div).offsetTop + vy - c.clientHeight / 2;
      }
      c.scrollLeft = Math.max(0, (c.scrollWidth - c.clientWidth) / 2);
    } catch (e) {
      Zotero.debug(`[ZoteroPi] keepViewport: ${e}`);
    }
  }

  // ------------------------------------------------------------------ key-sentence actions

  private buildPop(): void {
    const doc = this.doc;
    this.pop = h(doc, "div", { class: "zpo-pop", hidden: "true" });
    this.pop.addEventListener("mouseenter", () => this.showPop());
    this.pop.addEventListener("mouseleave", () => this.hidePop(false));
    this.root.append(this.pop);
  }

  private renderPop(): void {
    const doc = this.doc;
    this.pop.textContent = "";
    const add = (label: string, title: string, fn: (b: HTMLElement) => void, cls = "") => {
      const b = h(doc, "button", { class: "zpo-pop-btn" + (cls ? ` ${cls}` : ""), text: label, title });
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        fn(b);
      });
      this.pop.append(b);
    };
    this.pop.append(h(doc, "span", { class: "zpo-pop-logo" }, [logoMark(doc, 13)]));
    const source = this.popTarget?.region.text || this.popTarget?.region.query;
    if (source) add("复制", "复制重点原文", b => this.copy(b, source));
    if (!this.popTarget?.region.text) return;
    for (const a of getSettings().quickActions) {
      add(a.label, a.mode === "translate" ? "翻译这句话" : a.prompt.slice(0, 80), () => this.runAction(a));
    }
    add("问 AI", "把这句话引用到右侧 AI 侧栏，输入你的问题", () => this.askPanel());
    add("划重点", "用本节的代表颜色把这句话保存为高亮批注", (b) => void this.highlightSentence(b), "zpo-pop-mark");
    const mark = this.pop.querySelector(".zpo-pop-mark") as HTMLElement;
    mark.style.setProperty("--zpo-mark", this.popTarget?.color || this.colors.purple);
  }

  private showPop(): void {
    clearTimeout(this.popTimer);
    if (this.popOpen) return;
    this.renderPop();
    this.pop.hidden = false;
    this.popOpen = true;
    this.placePop();
  }

  private hidePop(now: boolean): void {
    clearTimeout(this.popTimer);
    const hide = () => {
      this.pop.hidden = true;
      this.popOpen = false;
    };
    if (now) hide();
    else this.popTimer = setTimeout(hide, 350);
  }

  /** Below the key sentence (above it if there is no room), inside the reader view. */
  private placePop(): void {
    const gd = this.popTarget;
    const g = this.geometry();
    if (!gd || !gd.focus.length || !g) return;
    const first = gd.focus[0];
    const last = gd.focus[gd.focus.length - 1];
    const pw = this.pop.offsetWidth || 260;
    const ph = this.pop.offsetHeight || 30;
    let left = Math.min(last.right - pw, g.view.right - pw - 8);
    left = Math.max(g.view.left + 8, Math.max(left, Math.min(first.left, last.left)));
    let top = last.bottom + 8;
    if (top + ph > g.view.bottom - 6) top = first.top - ph - 8;
    this.pop.style.left = `${Math.round(left)}px`;
    this.pop.style.top = `${Math.round(top)}px`;
  }

  private syncPageLabel(pageIndex: number): string {
    try {
      const viewer = waive(waive(waive(waive(this.reader?._internalReader)?._primaryView)?._iframeWindow)?.PDFViewerApplication?.pdfViewer);
      const label = waive(viewer?._pages?.[pageIndex] ?? viewer?.getPageView?.(pageIndex))?.pageLabel;
      if (label) return String(label);
    } catch {
      // fall back to 1-based page number
    }
    return String(pageIndex + 1);
  }

  private selectionOf(region: AnchorRegion): Selection | null {
    if (!region.text || !region.focus.length) return null;
    const top = region.focus.reduce((m, r) => Math.max(m, r[3]), -Infinity);
    const idx =
      region.viewBox && region.start !== undefined
        ? sortIndex(region.pageIndex, region.start, region.viewBox[3] - region.viewBox[1] - top)
        : undefined;
    return {
      text: region.text,
      position: { pageIndex: region.pageIndex, rects: region.focus },
      sortIndex: idx,
      pageLabel: this.syncPageLabel(region.pageIndex),
    };
  }

  private popAnchor(): DOMRect | null {
    const r = this.pop.getBoundingClientRect();
    return new this.win.DOMRect(r.left, r.top, r.width, r.height);
  }

  private runAction(a: QuickAction): void {
    const sel = this.popTarget && this.selectionOf(this.popTarget.region);
    if (!sel || !this.reader) return;
    const anchor = this.popAnchor();
    this.hidePop(true);
    this.host.runQuickAction(this.reader, a, sel, anchor);
  }

  private askPanel(): void {
    const sel = this.popTarget && this.selectionOf(this.popTarget.region);
    if (!sel) return;
    this.hidePop(true);
    this.host.askInPanel(sel.text, sel.pageLabel || "");
  }

  private async highlightSentence(btn: HTMLElement): Promise<void> {
    const gd = this.popTarget;
    const region = gd?.region;
    if (!region?.text || !region.viewBox || region.start === undefined || !this.reader) return;
    btn.setAttribute("disabled", "true");
    btn.textContent = "标注中…";
    try {
      const attachment = Zotero.Items.get(this.reader.itemID);
      const id = gd!.nodeId;
      const node = this.nodeData.get(id);
      const section = this.rows.get(id)?.getAttribute("data-section") || "";
      const role = (section === "abstract" && node && ROLE_COLORS[node.title]) || SECTION_COLORS[section] || "gray";
      const comment = node?.anchors.find(a => a.page === region.pageIndex + 1 && a.quote === region.query)?.comment || node?.summary || "";
      await saveRegionHighlight(attachment, {
        pageIndex: region.pageIndex,
        rects: region.focus,
        text: region.text,
        start: region.start,
        viewBox: region.viewBox,
        pageLabel: await getPageLabel(this.reader, region.pageIndex),
      }, gd!.color, ["脉络", colorRoles[role]], comment);
      btn.textContent = "✓ 已划重点";
    } catch (e: any) {
      Zotero.logError(e);
      btn.textContent = "标注失败";
      btn.removeAttribute("disabled");
    }
  }

  // ------------------------------------------------------------------ teardown

  destroy(): void {
    clearInterval(this.timer);
    if (this.popupRaf) this.win.cancelAnimationFrame(this.popupRaf);
    if (this.resizeRaf) this.win.cancelAnimationFrame(this.resizeRaf);
    this.popupRaf = 0;
    this.resizeRaf = 0;
    try {
      this.readerObs?.mo.disconnect();
    } catch {
      // gone
    }
    this.readerObs = null;
    this.closeMenu();
    this.doc.removeEventListener("pointerdown", this.onDocDown, true);
    this.doc.removeEventListener("keydown", this.onMenuKey, true);
    this.removeMarks();
    clearTimeout(this.popTimer);
    this.detachViewer();
    this.lightbox.destroy();
    this.regions.destroy();
    this.readingLayout.destroy();
    this.sdtNavPatch.destroy();
    this.releaseAll();
    this.cancelGuide();
    for (const u of this.unsubs) u();
    this.root.remove();
    this.doc.getElementById("zoteropi-outline-css")?.remove();
  }
}

function rectSig(r: DOMRect): string {
  return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
}

/**
 * Clip holes into an element where reader popups overlap it (evenodd path), so the popup shows
 * in front and clicks there fall through to it. Removes the clip when nothing overlaps.
 */
function cutHoles(el: HTMLElement, boxes: Box[]): void {
  const r = el.getBoundingClientRect();
  const pad = 6; // leave room for the popup's shadow
  const holes = boxes
    .map((b) => ({
      x: Math.max(0, b.left - pad - r.left),
      y: Math.max(0, b.top - pad - r.top),
      x2: Math.min(r.width, b.right + pad - r.left),
      y2: Math.min(r.height, b.bottom + pad - r.top),
    }))
    .filter((h) => h.x2 > h.x && h.y2 > h.y);
  if (!holes.length) {
    if (el.style.clipPath) el.style.clipPath = "";
    return;
  }
  const f = (n: number) => Math.round(n * 10) / 10;
  let d = `M0 0 H${f(r.width)} V${f(r.height)} H0 Z`;
  for (const h of holes) d += ` M${f(h.x)} ${f(h.y)} H${f(h.x2)} V${f(h.y2)} H${f(h.x)} Z`;
  el.style.clipPath = `path(evenodd, "${d}")`;
}

/** Background of the active viewer (pdf.js or Reading Mode SDTView), used for the strip the column occupies. */
function viewerBackground(view: any, isSdt = false): string {
  try {
    const win = waive(view?._iframeWindow);
    const doc = waive(win?.document);
    if (!win || !doc) return "";
    const candidates = isSdt
      ? [doc.getElementById("sdt-content"), doc.body, doc.documentElement]
      : [doc.getElementById("viewerContainer"), doc.getElementById("mainContainer"), doc.body, doc.documentElement];
    for (const el of candidates) {
      if (!el) continue;
      const bg = win.getComputedStyle(el).backgroundColor;
      if (bg && bg !== "transparent" && !/rgba\(.*,\s*0\)$/.test(bg)) return bg;
    }
  } catch {
    // fall through
  }
  return "";
}

/** Collect candidate SDT blocks covering `pageIndex` via catalog contentRange. */
function getPageCandidateBlocks(sdt: any, sdtDoc: Document, pageIndex: number): Element[] {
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
function findDomRangeInElement(doc: Document, root: Element, quote: string, adjacent: Element[] = []): Range | null {
  const blocks = [root];
  for (const el of adjacent) {
    if (!root.matches("p") || !el.matches("p") || blocks.at(-1)?.nextElementSibling !== el) break;
    blocks.push(el);
  }
  const span = findNormalizedQuoteRange(blocks.map(b => b.textContent).join(""), quote);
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

function anchorLabel(a: OutlineAnchor): string {
  if (a.figure) {
    const short = a.figure.replace(/^figure\s*/i, "图 ").replace(/^fig\.?\s*/i, "图 ").replace(/^table\s*/i, "表 ").replace(/^tab\.?\s*/i, "表 ");
    return `${short} · p.${a.page}`;
  }
  return a.quote ? `¶ p.${a.page}` : `p.${a.page}`;
}
