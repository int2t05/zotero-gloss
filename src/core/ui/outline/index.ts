/**
 * 文章脉络导航栏薄协调器（OutlineGutter）。
 * 视图适配、SVG 叠加层与脉络树视图分别由 `reader-view.ts`、`overlay.ts`、`tree-view.ts` 承担；
 * 本模块仅负责生命周期编排、原生侧栏/悬浮布局、头部与菜单交互、快捷悬浮卡及事件接线。
 */
import { AI_ASSIST_TAG, buildOrthogonalTags, readingColors } from "../../../shared/reading-colors";
import { saveRegionHighlight, sortIndex } from "../../annotate";
import { getPref, getSettings, saveSettings, setPref, type QuickAction } from "../../config";
import type { ContextTracker, PaperContext } from "../../context";
import { globalEvents } from "../../events";
import { listModels, type ModelInfo } from "../../llm";
import {
  resolveAnchor,
  type AnchorRegion,
  type OutlineService,
  type OutlineState,
} from "../../outline";
import { prepareImport, saveImport } from "../../outline-import";
import { outlineToMarkdown, type OutlineAnchor, type PaperOutline } from "../../outline-schema";
import { paperKey } from "../../paper";
import type { Selection } from "../../quick";
import {
  findReader,
  getPageLabel,
  getReadingModeButton,
  toggleReadingMode,
} from "../../reader-utils";
import { ensureStylesheet, h } from "../dom";
import { logoMark } from "../mark";
import { saveReadingFile } from "../save-file";
import { SdtLightbox } from "../sdt-lightbox";
import { isInsideBox } from "./geometry-helpers";
import {
  createModelBar,
  populateModelMenu,
  populateThinkingMenu,
  positionOutlineMenu,
} from "./menus";
import {
  isNativeSidebarSupported,
  NativeSidebarHost,
  SIDEBAR_PANEL_ID,
  SIDEBAR_TAB_ID,
} from "./native-sidebar";
import { OutlineOverlay, type MarksSummary } from "./overlay";
import { ReaderViewAdapter } from "./reader-view";
import { OutlineTreeView } from "./tree-view";
import {
  MAX_W,
  MIN_PDF_W,
  MIN_W,
  type MarkItem,
  type Mode,
  type OutlineHost,
  type PopTarget,
} from "./types";

export type { OutlineHost } from "./types";

/** 随目标 Document 生命周期整体创建/销毁的侧栏 DOM 壳状态，避免跨 docgroup 手工逐字段清空。 */
interface DocShell {
  doc: Document;
  treeView: OutlineTreeView;
  headEl: HTMLElement | null;
  headSig: string;
  modelBarEl: HTMLElement | null;
  modelSig: string;
  progress: { key: string; el: HTMLElement; stage: HTMLElement; skeleton: HTMLElement } | null;
  think: { el: HTMLElement; body: HTMLElement } | null;
  oneEl: HTMLElement | null;
  renderedKey: string;
}

export class OutlineGutter {
  private win: any;
  private doc: Document;
  private root!: HTMLElement;
  private overlayGutter!: HTMLElement;
  private gutter!: HTMLElement;
  private resizer!: HTMLElement;
  private menu!: HTMLElement;
  private pop!: HTMLElement;

  private view = new ReaderViewAdapter();
  private overlay!: OutlineOverlay;
  private shell!: DocShell;
  private lightbox: SdtLightbox;
  private nativeSidebar: NativeSidebarHost;

  private ctx: PaperContext | null = null;
  private reader: any = null;
  private outline: PaperOutline | null = null;
  private mode: Mode = "none";
  private sidebarMounted = false;
  private loadingSince = 0;
  private width = 0;
  private dragging = false;
  private moving: { x: number; y: number } | null = null;
  private importing = false;
  private menuKind: "actions" | "model" | "thinking" | null = null;

  /** 跨文档保留的论文级 UI 状态。 */
  private expanded = new Map<string, Set<string>>();
  private seen = new Map<string, Set<string>>();
  private activeId: string | null = null;
  private colors = readingColors("");
  private lastPage = -1;

  private popTarget: PopTarget | null = null;
  private popOpen = false;
  private popTimer: ReturnType<typeof setTimeout> | null = null;
  private copyTimers = new Set<ReturnType<typeof setTimeout>>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readerObs: { doc: any; mo: any } | null = null;
  private popupRaf = 0;
  private viewerWin: Window | null = null;
  private resizeRaf = 0;
  private unsubs: (() => void)[] = [];

  constructor(
    win: any,
    private service: OutlineService,
    context: ContextTracker,
    private host: OutlineHost,
  ) {
    this.win = win;
    this.doc = win.document;
    this.build();
    this.lightbox = new SdtLightbox(win);
    this.nativeSidebar = new NativeSidebarHost({
      onActiveChange: (reader, active) => {
        if (reader !== this.reader) return;
        if (!active) this.closeMenu();
        this.layout();
      },
    });
    this.nativeSidebar.syncAll();
    this.unsubs.push(
      context.changes.on((c) => this.attach(c)),
      service.changes.on((ch) => {
        if (this.ctx && ch.key === paperKey(this.ctx.ref)) this.render(ch.state);
      }),
      globalEvents.on((ev) => {
        if (ev.type === "settings-changed" && this.ctx) {
          this.width = getSettings().outlineWidth;
          this.shell.modelSig = "";
          this.shell.renderedKey = "";
          this.render(this.service.state(this.ctx.ref));
        }
      }),
    );
    this.timer = setInterval(() => this.tick(), 300);
    this.attach(context.get());
  }

  // ------------------------------------------------------------------ DOM 与 docgroup 壳

  private createDocShell(doc: Document): DocShell {
    const treeView = new OutlineTreeView(doc, {
      getExpandedSet: (pk) => this.expandedSet(pk),
      getSeenSet: (pk) => this.seenSet(pk),
      getActiveId: () => this.activeId,
      onSelect: (id) => this.select(id),
      onJump: (anchor, rowEl, color) => void this.jump(anchor, rowEl, color),
      onCopy: (btn, text) => this.copy(btn, text),
      scheduleFrame: (cb) => this.win.requestAnimationFrame(cb),
      cancelFrame: (id) => this.win.cancelAnimationFrame(id),
    });
    return {
      doc,
      treeView,
      headEl: null,
      headSig: "",
      modelBarEl: null,
      modelSig: "",
      progress: null,
      think: null,
      oneEl: null,
      renderedKey: "",
    };
  }

  private replaceDocShell(doc: Document): void {
    this.shell?.treeView.destroy();
    this.shell = this.createDocShell(doc);
  }

  private build(): void {
    const doc = this.doc;
    ensureStylesheet(doc, "gloss-outline-css", "chrome://gloss/content/outline.css");
    this.root = h(doc, "div", { class: "glo-root" });
    this.overlayGutter = h(doc, "div", { class: "glo-gutter", hidden: "true" });
    this.gutter = this.overlayGutter;
    this.shell = this.createDocShell(doc);
    this.bindGutterListeners(this.overlayGutter);
    this.overlay = new OutlineOverlay(this.win, doc, this.root, this.view, {
      getMode: () => this.mode,
      getCurrentReader: () => this.reader,
      onGuideCancelled: (guide) => {
        if (this.popTarget === guide) {
          this.hidePop(true);
          this.popTarget = null;
        }
      },
      onMarksRemoved: (items) => {
        if (this.popTarget && items.includes(this.popTarget as MarkItem)) {
          this.hidePop(true);
          this.popTarget = null;
        }
      },
      onActiveTargetMoved: (target) => {
        if (!this.popOpen || !this.popTarget) return;
        if (Array.isArray(target) ? target.includes(this.popTarget as MarkItem) : true) {
          this.placePop();
        }
      },
    });
    this.resizer = h(doc, "div", {
      class: "glo-resizer",
      hidden: "true",
      title: "拖动调整脉络宽度（PDF 随之缩放）",
    });
    this.resizer.addEventListener("pointerdown", (e) => this.startResize(e as PointerEvent));
    this.resizer.addEventListener("dblclick", () => {
      this.width = 300;
      saveSettings({ outlineWidth: 300 });
      this.layout();
    });
    this.menu = h(doc, "div", { class: "glo-menu", hidden: "true" });
    this.root.append(this.overlayGutter, this.resizer, this.overlay.guideSvg, this.menu);
    this.buildPop();
    doc.addEventListener("pointerdown", this.onDocDown, true);
    doc.addEventListener("keydown", this.onMenuKey, true);
    doc.documentElement.appendChild(this.root);
  }

  private onGutterWheel = (e: Event): void => {
    const we = e as WheelEvent;
    const b = this.shell.treeView.body;
    const canScroll =
      b.isConnected &&
      (we.deltaY < 0 ? b.scrollTop > 0 : b.scrollTop + b.clientHeight < b.scrollHeight - 1);
    if (canScroll && b.contains(we.target as Node)) return;
    this.view.scrollWheel(this.reader, we);
  };

  private bindGutterListeners(el: HTMLElement): void {
    el.addEventListener("wheel", this.onGutterWheel, { passive: true });
    el.addEventListener("pointerdown", this.onDocDown, true);
  }

  private unbindGutterListeners(el: HTMLElement): void {
    try {
      el.removeEventListener("wheel", this.onGutterWheel);
      el.removeEventListener("pointerdown", this.onDocDown, true);
    } catch {
      // 目标文档已卸载
    }
  }

  private gutterFrameOffset(): { x: number; y: number } {
    if (!this.sidebarMounted || !this.reader?._iframe) return { x: 0, y: 0 };
    try {
      const r = (this.reader._iframe as Element).getBoundingClientRect();
      return { x: r.left, y: r.top };
    } catch {
      return { x: 0, y: 0 };
    }
  }

  /**
   * 挂载或卸载脉络容器。
   * Zotero 10 / Gecko 140 禁止在 chrome 主窗口（XHTML）与阅读器 iframe（HTML）间跨 docgroup
   * 移动/收养节点，因此在目标文档内整体重建 `DocShell`（含 `OutlineTreeView`）。
   */
  private mountGutter(target: HTMLElement | null): void {
    if (target) {
      const targetDoc = target.ownerDocument;
      if (this.gutter === this.overlayGutter || this.gutter.ownerDocument !== targetDoc) {
        if (this.gutter !== this.overlayGutter) {
          this.unbindGutterListeners(this.gutter);
          try {
            this.gutter.remove();
          } catch {
            // 旧阅读器文档已卸载
          }
        } else {
          this.overlayGutter.hidden = true;
        }
        const nextGutter = h(targetDoc, "div", { class: "glo-gutter" });
        this.bindGutterListeners(nextGutter);
        this.gutter = nextGutter;
        this.replaceDocShell(targetDoc);
      }
      if (this.gutter.parentElement !== target) target.appendChild(this.gutter);
      const s = this.gutter.style;
      if (s.left) s.left = "";
      if (s.top) s.top = "";
      if (s.width) s.width = "";
      if (s.maxHeight) s.maxHeight = "";
      if (s.clipPath) s.clipPath = "";
      this.gutter.hidden = false;
      this.sidebarMounted = true;
    } else {
      if (this.gutter !== this.overlayGutter) {
        this.unbindGutterListeners(this.gutter);
        try {
          this.gutter.remove();
        } catch {
          // 旧阅读器文档已卸载
        }
        this.gutter = this.overlayGutter;
        this.replaceDocShell(this.doc);
      }
      if (this.overlayGutter.parentElement !== this.root) this.root.appendChild(this.overlayGutter);
      this.sidebarMounted = false;
    }
  }

  private onDocDown = (e: Event): void => {
    if (!this.menuKind) return;
    const t = e.target as Node | null;
    if (
      t &&
      (this.menu.contains(t) ||
        this.shell.headEl?.contains(t) ||
        this.shell.modelBarEl?.contains(t))
    )
      return;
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

  private copy(button: HTMLElement, text: string): void {
    if (!text || button.dataset["copying"]) return;
    const label = button.textContent;
    button.dataset["copying"] = "1";
    try {
      Zotero.Utilities.Internal.copyTextToClipboard(text);
      button.textContent = "✓";
    } catch {
      button.textContent = "×";
    }
    const timer = setTimeout(() => {
      this.copyTimers.delete(timer);
      button.textContent = label;
      delete button.dataset["copying"];
    }, 1200);
    this.copyTimers.add(timer);
  }

  private btn(label: string, title: string, fn: () => void): HTMLElement {
    const b = h(this.shell.doc, "button", { class: "glo-btn", title, text: label });
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      fn();
    });
    return b;
  }

  private expandedSet(key?: string): Set<string> {
    const k = key || (this.ctx ? paperKey(this.ctx.ref) : "");
    let set = this.expanded.get(k);
    if (!set) {
      set = new Set();
      this.expanded.set(k, set);
    }
    return set;
  }

  private seenSet(key?: string): Set<string> {
    const k = key || (this.ctx ? paperKey(this.ctx.ref) : "");
    let set = this.seen.get(k);
    if (!set) {
      set = new Set();
      this.seen.set(k, set);
    }
    return set;
  }

  // ------------------------------------------------------------------ 上下文与视图模式

  private attach(ctx: PaperContext | null): void {
    const reader =
      ctx?.source === "reader" && ctx.attachmentID ? findReader(ctx.attachmentID) : null;
    const isPdf = reader && (reader.type === "pdf" || reader._type === "pdf" || !reader.type);
    // 脉络和坐标跟随附件；保留对话和文献上下文的父条目引用。
    const attachment = isPdf && ctx ? Zotero.Items.get(ctx.attachmentID) : null;
    if (attachment && ctx)
      ctx = { ...ctx, ref: { libraryID: attachment.libraryID, itemKey: attachment.key } };
    const sameKey =
      reader === this.reader && ctx && this.ctx && paperKey(ctx.ref) === paperKey(this.ctx.ref);
    this.ctx = isPdf ? ctx : null;
    this.reader = isPdf ? reader : null;
    if (!sameKey) {
      this.closeMenu();
      this.overlay.cancelGuide();
      this.overlay.removeMarks();
      this.shell.renderedKey = "";
      this.lastPage = -1;
    }
    this.syncViewMode(false);
    this.syncViewerListeners();
    this.nativeSidebar.syncAll();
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

  private syncViewMode(rerender = true): void {
    if (!this.view.syncViewMode(this.reader)) return;
    this.root.setAttribute("data-view-mode", this.view.viewMode);
    this.lastPage = -1;
    this.shell.headSig = "";
    this.shell.renderedKey = "";
    if (!rerender) return;
    this.syncViewerListeners();
    this.layout();
    if (this.ctx) this.render(this.service.state(this.ctx.ref));
    this.syncMarks();
  }

  // ------------------------------------------------------------------ 布局与拖拽

  private startMove(e: PointerEvent): void {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    const g = this.view.geometry(this.reader);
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
    this.root.classList.add("glo-resizing");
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
      this.root.classList.remove("glo-resizing");
      this.layout();
      saveSettings({ outlineWidth: Math.round(this.width) });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  private tick(): void {
    this.syncViewMode(true);
    this.view.syncReadingSupport(this.reader, getSettings());
    this.syncViewerListeners();
    this.nativeSidebar.syncAll();
    this.layout();
    this.updatePopups();
    this.updateReadingPosition();
    const el = this.gutter.querySelector(".glo-elapsed");
    if (el && this.loadingSince)
      el.textContent = `${Math.round((Date.now() - this.loadingSince) / 1000)}s`;
  }

  private layout(): void {
    const g = this.ctx ? this.view.geometry(this.reader) : null;
    const settings = getSettings();
    this.view.syncReadingLayout(this.reader, settings);
    const sb = this.ctx && this.reader ? this.nativeSidebar.sync(this.reader) : null;
    const vo = this.view.vo;
    if (sb?.supported) {
      this.view.releaseAll();
      const nextMode: Mode = sb.active && sb.panel ? "sidebar" : "none";
      if (nextMode !== this.mode) {
        this.mode = nextMode;
        this.root.setAttribute("data-mode", nextMode);
        this.shell.headSig = "";
        this.shell.renderedKey = "";
        if (nextMode === "none") {
          this.closeMenu();
          this.overlay.cancelGuide();
        }
      }
      if (sb.active && sb.panel) {
        this.mountGutter(sb.panel);
        if (this.ctx) this.render(this.service.state(this.ctx.ref));
      } else {
        this.mountGutter(null);
        this.gutter.hidden = true;
      }
      this.resizer.hidden = true;
      this.lightbox.sync(
        g && g.viewMode === "sdt" ? this.reader : null,
        vo.ox,
        vo.oy,
        vo.sx,
        vo.sy,
      );
      return;
    }
    this.mountGutter(null);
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
      if (!visible) mode = "none";
      else if (!floating && g.hostWidth - width >= MIN_PDF_W) mode = "docked";
      else mode = "floating";
    }
    this.view.releaseAll(mode === "docked" ? this.reader : undefined);
    if (mode === "docked") this.view.reserve(this.reader, width, right);
    else if (this.reader) this.view.reserve(this.reader, 0);
    this.view.keepViewport(this.reader);

    if (mode !== this.mode) {
      this.mode = mode;
      this.root.setAttribute("data-mode", mode);
      if (mode === "none") this.overlay.cancelGuide();
    }
    const showCard = mode === "docked" || mode === "floating";
    this.gutter.hidden = !showCard;
    this.resizer.hidden = !showCard;
    this.lightbox.sync(g && g.viewMode === "sdt" ? this.reader : null, vo.ox, vo.oy, vo.sx, vo.sy);
    if (!g || !showCard) return;

    const height = g.view.bottom - g.view.top - 16;
    const offset = floating
      ? Math.max(8, Math.min(height - 100, this.moving?.y ?? settings.outlineY))
      : 8;
    const top = g.view.top + offset;
    const cardW = mode === "docked" ? width - 12 : Math.min(width, g.hostWidth - 24);
    const maxLeft = g.hostWidth - cardW - 6;
    const left =
      g.hostLeft +
      (floating
        ? Math.max(6, Math.min(maxLeft, this.moving?.x ?? settings.outlineX))
        : right
          ? maxLeft
          : 6);
    this.place(this.gutter, left, top, cardW, height + 8 - offset);
    const r = this.gutter.getBoundingClientRect();
    Object.assign(this.resizer.style, {
      left: `${Math.round(right ? left - 7 : left + cardW + 1)}px`,
      top: `${Math.round(top)}px`,
      height: `${Math.round(Math.max(r.height, 60))}px`,
    });
  }

  private place(el: HTMLElement, left: number, top: number, width: number, height: number): void {
    const s = el.style;
    const px = (n: number) => `${Math.round(n)}px`;
    if (s.left !== px(left)) s.left = px(left);
    if (s.top !== px(top)) s.top = px(top);
    if (s.width !== px(width)) s.width = px(width);
    if (s.maxHeight !== px(height)) s.maxHeight = px(height);
  }

  private setExpanded(expanded: boolean): void {
    if (!expanded) this.closeMenu();
    if (this.reader && isNativeSidebarSupported(this.reader)) {
      this.nativeSidebar.setExpanded(this.reader, expanded);
      this.layout();
      return;
    }
    saveSettings({ outlineVisible: expanded });
    this.layout();
  }

  /** 工具栏 / 菜单开关：展开或收起脉络视图，避免误关用户原本打开的原生侧栏。 */
  toggle(): void {
    if (this.reader) {
      const sb = this.nativeSidebar.sync(this.reader);
      if (sb.supported) {
        this.setExpanded(!sb.open || !sb.active);
        return;
      }
    }
    this.setExpanded(!getSettings().outlineVisible);
  }

  // ------------------------------------------------------------------ 菜单与操作

  private buildModelBar(
    configuredModel: string,
    effectiveModel: string,
    thinking: string,
    curModel: ModelInfo | undefined,
    fixedEffort: boolean,
    streaming: boolean,
  ): HTMLElement {
    return createModelBar(this.shell.doc, {
      configuredModel,
      effectiveModel,
      thinking,
      curModel,
      fixedEffort,
      streaming,
      onToggleModel: (btn) => {
        if (this.menuKind === "model") this.closeMenu();
        else this.openModelMenu(btn);
      },
      onToggleThinking: (btn) => {
        if (this.menuKind === "thinking") this.closeMenu();
        else this.openThinkingMenu(btn, curModel);
      },
    });
  }

  private placeMenu(anchor: HTMLElement, minWidth = 220): void {
    positionOutlineMenu(
      this.win,
      this.gutter,
      this.menu,
      anchor,
      minWidth,
      this.gutterFrameOffset(),
    );
  }

  private openActions(anchor: HTMLElement): void {
    if (this.menuKind === "actions") {
      this.closeMenu();
      return;
    }
    this.menuKind = "actions";
    this.menu.textContent = "";
    const option = (label: string, fn: () => void) => {
      const button = h(this.doc, "button", { class: "glo-menu-opt", text: label });
      button.addEventListener("click", () => {
        this.closeMenu();
        fn();
      });
      this.menu.append(button);
    };
    const sep = () => this.menu.append(h(this.doc, "div", { class: "glo-menu-sep" }));
    if (!this.sidebarMounted) {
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
    }
    option(this.importing ? "正在导入…" : "导入为批注", () => void this.importHighlights());
    option("复制全部", () => {
      if (this.outline) this.copy(anchor, outlineToMarkdown(this.outline, true));
    });
    option("导出 Markdown", () => {
      if (this.outline) {
        void saveReadingFile("文章脉络", "md", outlineToMarkdown(this.outline, true)).catch((e) =>
          this.win.alert(String(e)),
        );
      }
    });
    sep();
    if (this.marksOn()) {
      option("重新定位重点", () => {
        this.view.clearTargetCache();
        this.overlay.removeMarks();
        this.syncMarks();
      });
    }
    option("全部展开 / 折叠", () => this.shell.treeView.toggleAll());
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
      const counts =
        "新增 " +
        (plan.items.length - plan.updates) +
        " 条，补评论 " +
        plan.updates +
        " 条，合并重复 " +
        plan.merged +
        " 条，已有 " +
        plan.existing +
        " 条，跳过图表或无法唯一定位的引文 " +
        plan.skipped +
        " 条。";
      if (!plan.items.length) return this.win.alert(counts);
      if (
        !this.win.confirm(
          counts +
            `\n\n按主题添加高亮、标签和解读。仅补齐「${AI_ASSIST_TAG}」高亮的空评论，保留已有评论。\n\n导入当前论文？`,
        )
      )
        return;
      const failed = await saveImport(plan);
      this.win.alert(
        "已处理 " +
          (plan.items.length - failed) +
          " 条批注。" +
          (failed ? "失败 " + failed + " 条，可重试。" : ""),
      );
    } catch (error) {
      this.win.alert("无法导入批注。" + String(error));
    } finally {
      this.importing = false;
    }
  }

  private openModelMenu(anchor: HTMLElement): void {
    this.menuKind = "model";
    populateModelMenu(this.doc, this.menu, {
      closeMenu: () => this.closeMenu(),
      reopenMenu: () => {
        if (this.menuKind === "model" && this.shell.modelBarEl) {
          const btn = this.shell.modelBarEl.querySelector(".glo-model-btn") as HTMLElement | null;
          if (btn) this.openModelMenu(btn);
        }
      },
    });
    this.placeMenu(anchor, 240);
  }

  private openThinkingMenu(anchor: HTMLElement, curModel?: ModelInfo): void {
    this.menuKind = "thinking";
    populateThinkingMenu(this.doc, this.menu, curModel, () => this.closeMenu());
    this.placeMenu(anchor, 140);
  }

  // ------------------------------------------------------------------ 渲染与协调

  private render(state: OutlineState): void {
    const shell = this.shell;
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
    const inSidebar = this.sidebarMounted;
    const key = `${pk}|${state.status}|${detail}|${modelSig}|${this.view.viewMode}|${hasRmBtn}|${dockSide}|${inSidebar}|${JSON.stringify(s.readingColors || {})}`;
    if (key === shell.renderedKey) return;
    shell.renderedKey = key;

    const doc = shell.doc;
    const streaming = state.status === "loading";
    this.outline =
      state.status === "ready" ? state.outline : streaming ? state.partial || null : null;
    this.loadingSince = streaming ? state.started : 0;
    const o = this.outline;
    const hasNodes = !!o?.sections.length;

    const headSig = `${pk}|${state.status}|${this.marksOn()}|${this.view.viewMode}|${hasRmBtn}|${dockSide}|${inSidebar}`;
    if (shell.headSig !== headSig || !shell.headEl) {
      shell.headSig = headSig;
      shell.headEl = this.buildHeader(doc, state, hasRmBtn, dockSide, inSidebar);
    }

    if (shell.modelSig !== modelSig || !shell.modelBarEl) {
      shell.modelSig = modelSig;
      shell.modelBarEl = this.buildModelBar(
        s.outlineModel,
        effId,
        s.outlineThinking,
        curModel,
        fixedEffort,
        streaming,
      );
    }

    let status: HTMLElement | null = null;
    if (streaming) {
      if (!shell.progress || shell.progress.key !== pk) {
        const cancel = h(doc, "button", { class: "glo-link", text: "取消" });
        cancel.addEventListener("click", () => this.ctx && this.service.cancel(this.ctx.ref));
        const stage = h(doc, "span");
        const skeleton = h(
          doc,
          "div",
          { class: "glo-skeleton" },
          [1, 2, 3, 4, 5].map(() => h(doc, "div", { class: "glo-skel-line" })),
        );
        const el = h(doc, "div", { class: "glo-status" }, [
          h(doc, "div", { class: "glo-progress" }, [
            h(doc, "div", { class: "glo-spinner" }),
            stage,
            h(doc, "span", { class: "glo-elapsed", text: "0s" }),
            h(doc, "span", { class: "glo-spacer" }),
            cancel,
          ]),
          skeleton,
        ]);
        shell.progress = { key: pk, el, stage, skeleton };
      }
      const p = shell.progress;
      if (p.stage.textContent !== state.stage) p.stage.textContent = state.stage || "正在分析…";
      p.el.classList.toggle("glo-status-compact", hasNodes);
      p.skeleton.hidden = hasNodes || !!state.thinking;
      status = p.el;
    } else {
      shell.progress = null;
      if (state.status === "error") {
        const retry = h(doc, "button", { class: "glo-go", text: "重新生成文章脉络" });
        retry.addEventListener(
          "click",
          () => this.ctx && this.service.generate(this.ctx.ref, true),
        );
        status = h(doc, "div", { class: "glo-status glo-error" }, [
          h(doc, "div", { text: state.message }),
          retry,
        ]);
      } else if (state.status === "idle") {
        const go = h(doc, "button", { class: "glo-go", text: "生成文章脉络" });
        go.addEventListener("click", () => this.ctx && this.service.generate(this.ctx.ref));
        status = h(doc, "div", { class: "glo-status" }, [
          h(doc, "div", { text: "按主题梳理论文，点击引文回到原文。" }),
          go,
        ]);
      }
    }

    let think: HTMLElement | null = null;
    if (streaming && !hasNodes && state.thinking) {
      think = this.thinkBox(state.thinking);
    } else {
      shell.think = null;
    }

    if (o?.oneLine) {
      if (!shell.oneEl) shell.oneEl = h(doc, "div", { class: "glo-one" });
      if (shell.oneEl.textContent !== o.oneLine) shell.oneEl.textContent = o.oneLine;
    } else {
      shell.oneEl = null;
    }

    if (hasNodes && o) {
      shell.treeView.reconcile(pk, o, this.colors, streaming);
    } else {
      shell.treeView.clear();
    }

    const parts = [
      shell.headEl,
      shell.modelBarEl,
      status,
      think,
      shell.oneEl,
      hasNodes ? shell.treeView.body : null,
    ].filter(Boolean) as HTMLElement[];
    this.setParts(parts);
    this.syncMarks();
  }

  private buildHeader(
    doc: Document,
    state: OutlineState,
    hasRmBtn: boolean,
    dockSide: string,
    inSidebar: boolean,
  ): HTMLElement {
    const head = h(doc, "div", { class: "glo-head" }, [
      h(doc, "span", { class: "glo-logo" }, [logoMark(doc, 11)]),
      h(doc, "span", { class: "glo-heading", text: "脉络" }),
    ]);
    if (!inSidebar) {
      head.style.cursor = "move";
      head.title = "拖动悬浮，靠近左右边缘停靠";
      head.addEventListener("pointerdown", (e) => this.startMove(e as PointerEvent));
    }
    head.append(h(doc, "span", { class: "glo-spacer" }));
    if (hasRmBtn) {
      const rmOn = this.view.viewMode === "sdt";
      const rmBtn = this.btn(
        "阅读",
        rmOn
          ? "已联动 Zotero 阅读模式（点击切回 PDF 原版视图）"
          : "切换至 Zotero 阅读模式（文章脉络将自动联动重排定位）",
        () => {
          if (this.reader) toggleReadingMode(this.reader);
        },
      );
      rmBtn.classList.add("glo-btn-text", "glo-btn-rm");
      rmBtn.setAttribute("data-on", String(rmOn));
      head.append(rmBtn);
    }
    if (state.status === "ready") {
      const on = this.marksOn();
      const t = this.btn(
        "重点",
        on ? "隐藏文中所有重点块与重点句" : "在文中显示所有重点块（浅色底）与重点句",
        () => this.toggleMarks(),
      );
      t.classList.add("glo-btn-text");
      t.setAttribute("data-on", String(on));
      t.classList.add("glo-marks-toggle");
      head.append(t);
    }
    if (!inSidebar) {
      const nextSide = dockSide === "right" ? "left" : "right";
      const swap = this.btn(
        dockSide === "right" ? "⇤" : "⇥",
        nextSide === "right" ? "停靠到右侧" : "停靠到左侧",
        () => {
          saveSettings({ outlineSide: nextSide });
          this.layout();
          if (this.ctx) this.render(this.service.state(this.ctx.ref));
        },
      );
      swap.setAttribute("aria-label", nextSide === "right" ? "停靠到右侧" : "停靠到左侧");
      head.append(swap);
    }
    if (state.status === "ready") {
      const more = this.btn("⋯", "更多操作", () => this.openActions(more));
      more.setAttribute("aria-label", "脉络操作");
      head.append(more);
    }
    head.append(
      this.btn(!inSidebar && dockSide === "right" ? "›" : "‹", "收起脉络", () =>
        this.setExpanded(false),
      ),
    );
    return head;
  }

  private setParts(parts: HTMLElement[]): void {
    const g = this.gutter;
    parts.forEach((p, i) => {
      if (g.children[i] !== p) g.insertBefore(p, g.children[i] || null);
    });
    while (g.children.length > parts.length) g.lastElementChild?.remove();
  }

  private thinkBox(text: string): HTMLElement {
    const shell = this.shell;
    if (!shell.think) {
      const doc = shell.doc;
      const body = h(doc, "div", { class: "glo-think-body" });
      const chevron = h(doc, "span", { class: "glo-think-chevron", text: "›" });
      const headRow = h(doc, "div", { class: "glo-think-head", title: "展开 / 收起思考过程" }, [
        h(doc, "span", { class: "glo-think-dot" }),
        h(doc, "span", { text: "思考过程" }),
        h(doc, "span", { class: "glo-spacer" }),
        chevron,
      ]);
      const el = h(doc, "div", { class: "glo-think" }, [headRow, body]);
      el.classList.toggle("glo-think-collapsed", !!getPref<boolean>("outlineThinkCollapsed"));
      headRow.addEventListener("click", () => {
        const collapsed = !el.classList.contains("glo-think-collapsed");
        el.classList.toggle("glo-think-collapsed", collapsed);
        setPref("outlineThinkCollapsed", collapsed);
        if (!collapsed) body.scrollTop = body.scrollHeight;
      });
      shell.think = { el, body };
    }
    const { el, body } = shell.think;
    const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 8;
    if (body.textContent !== text) body.textContent = text;
    if (atBottom) body.scrollTop = body.scrollHeight;
    return el;
  }

  private select(id: string): void {
    this.activeId = id;
    this.shell.treeView.applyActive(id);
  }

  private updateReadingPosition(): void {
    if (
      !this.outline ||
      (this.mode !== "sidebar" && this.mode !== "docked" && this.mode !== "floating")
    )
      return;
    const page = this.view.currentPageNumber(this.reader);
    if (page < 1 || page === this.lastPage) return;
    this.lastPage = page;
    this.shell.treeView.updateReadingSection(this.outline, page);
  }

  // ------------------------------------------------------------------ 跳转与重点标记

  private async jump(
    anchor: OutlineAnchor,
    rowEl: HTMLElement,
    color = this.colors["purple"] ?? "",
  ): Promise<void> {
    const reader = this.reader;
    if (!reader) return;
    const region = await resolveAnchor(reader, anchor);
    if (!region || reader !== this.reader) return;
    if (!this.view.jumpTo(reader, region)) return;
    this.overlay.showGuide(reader, region, rowEl, () => this.gutterFrameOffset(), color);
  }

  private marksOn(): boolean {
    return !!getPref<boolean>("outlineMarksVisible");
  }

  private toggleMarks(): void {
    setPref("outlineMarksVisible", !this.marksOn());
    this.shell.headSig = "";
    this.shell.renderedKey = "";
    if (this.ctx) this.render(this.service.state(this.ctx.ref));
  }

  private syncMarks(): void {
    const o = this.outline;
    const ctx = this.ctx;
    const ready = !!ctx && !!o && this.service.state(ctx.ref).status === "ready";
    if (!ready || !ctx || !o || !this.marksOn() || !this.reader) {
      this.overlay.removeMarks();
      return;
    }
    const key = `${paperKey(ctx.ref)}|${o.created}|${this.view.viewMode}|${JSON.stringify(this.colors)}`;
    if (this.overlay.marksKey === key) return;
    this.overlay.removeMarks();
    void this.overlay.buildMarks(
      key,
      this.reader,
      o,
      (id) => this.shell.treeView.colorOf(id),
      (id) => this.shell.treeView.getChipElements(id),
      (summary) => this.updateMarksToggle(summary),
    );
  }

  private updateMarksToggle(summary: MarksSummary): void {
    const toggle = this.shell.headEl?.querySelector(".glo-marks-toggle");
    if (!toggle) return;
    const reasons = [
      summary.ambiguous ? `重复 ${summary.ambiguous}` : "",
      summary.fallback ? `页首回退 ${summary.fallback}` : "",
    ].filter(Boolean);
    const unlocated = summary.total - summary.found;
    toggle.textContent = `重点 ${summary.found}/${summary.total}`;
    toggle.setAttribute(
      "title",
      `已定位 ${summary.exact} · 近似 ${summary.found - summary.exact} · 未定位 ${unlocated}` +
        (reasons.length ? `（${reasons.join("，")}）` : "（缺少坐标或未匹配原文）"),
    );
  }

  // ------------------------------------------------------------------ 查看器事件与弹窗避让

  private syncViewerListeners(): void {
    const win = this.view.activeViewerWindow(this.reader);
    this.syncReaderObserver();
    if (win === this.viewerWin) return;
    this.detachViewer();
    if (!win) return;
    this.viewerWin = win;
    win.addEventListener("pointerdown", this.onViewerDown, true);
    win.addEventListener("mousemove", this.onViewerMove, true);
    win.addEventListener("resize", this.onViewerResize);
    this.view.resetViewportTracking();
    this.view.keepViewport(this.reader);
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

  private isOwnSidebarMutation(records: MutationRecord[]): boolean {
    return records.every((r) =>
      (r.target as Element).closest?.(`#${SIDEBAR_PANEL_ID}, #${SIDEBAR_TAB_ID}`),
    );
  }

  private syncReaderObserver(): void {
    let doc: any = null;
    try {
      doc = this.reader?._iframeWindow?.document || null;
    } catch {
      doc = null;
    }
    if (this.readerObs?.doc === doc) return;
    this.detachReaderObserver();
    if (!doc?.body) {
      this.updatePopups();
      return;
    }
    const mo = new doc.defaultView.MutationObserver((records: MutationRecord[]) => {
      if (
        records.some(
          (r) =>
            r.type === "childList" &&
            [...r.addedNodes, ...r.removedNodes].some(
              (node) => (node as Element).id === "sidebarContainer",
            ),
        )
      ) {
        this.layout();
      }
      if (this.isOwnSidebarMutation(records)) return;
      this.schedulePopupCheck();
    });
    mo.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    doc.addEventListener("pointerdown", this.onDocDown, true);
    doc.addEventListener("keydown", this.onMenuKey, true);
    this.readerObs = { doc, mo };
    this.updatePopups();
  }

  private detachReaderObserver(): void {
    const obs = this.readerObs;
    this.readerObs = null;
    if (!obs) return;
    try {
      obs.mo.disconnect();
      obs.doc.removeEventListener("pointerdown", this.onDocDown, true);
      obs.doc.removeEventListener("keydown", this.onMenuKey, true);
    } catch {
      // gone
    }
  }

  private schedulePopupCheck(): void {
    if (this.popupRaf) return;
    this.popupRaf = this.win.requestAnimationFrame(() => {
      this.popupRaf = 0;
      this.syncViewMode(true);
      this.updatePopups();
    });
  }

  private updatePopups(): void {
    const els = this.sidebarMounted
      ? [this.resizer, this.pop]
      : [this.gutter, this.resizer, this.pop];
    if (this.sidebarMounted && this.gutter.style.clipPath) this.gutter.style.clipPath = "";
    this.overlay.updatePopups(this.reader, this.readerObs?.doc || null, this.mode, els);
  }

  private onViewerDown = (e: PointerEvent): void => {
    this.closeMenu();
    const vo = this.view.vo;
    const x = vo.ox + e.clientX * vo.sx;
    const y = vo.oy + e.clientY * vo.sy;
    const hits = this.overlay.marksItems.filter((it) =>
      it.focus.some((b) => isInsideBox(b, x, y, 2)),
    );
    if (hits.length) {
      const ids = [...new Set(hits.map((it) => it.nodeId))];
      const nextId = ids[(ids.indexOf(this.activeId || "") + 1) % ids.length];
      if (nextId !== undefined) this.shell.treeView.reveal(nextId);
    }
    const gd = this.overlay.activeGuide;
    if (gd && !isInsideBox(gd.box, x, y, 4)) this.overlay.cancelGuide();
  };

  private onViewerMove = (e: MouseEvent): void => {
    const vo = this.view.vo;
    const x = vo.ox + e.clientX * vo.sx;
    const y = vo.oy + e.clientY * vo.sy;
    const over = (t: PopTarget | null | undefined) =>
      !!t && !!(t.region.text || t.region.query) && t.focus.some((b) => isInsideBox(b, x, y, 3));
    const guide = this.overlay.activeGuide;
    let target: PopTarget | null = null;
    if (over(guide)) target = guide;
    else {
      const items = this.overlay.marksItems;
      target =
        items.find((it) => it.nodeId === this.activeId && over(it)) ||
        items.find((it) => over(it)) ||
        null;
    }
    if (target) {
      if (this.popOpen && this.popTarget !== target) this.hidePop(true);
      this.popTarget = target;
      this.showPop();
    } else if (this.popOpen) {
      this.hidePop(false);
    }
  };

  private onViewerResize = (): void => {
    if (this.resizeRaf) return;
    this.resizeRaf = this.win.requestAnimationFrame(() => {
      this.resizeRaf = 0;
      this.layout();
    });
  };

  // ------------------------------------------------------------------ 关键句快捷悬浮卡

  private buildPop(): void {
    const doc = this.doc;
    this.pop = h(doc, "div", { class: "glo-pop", hidden: "true" });
    this.pop.addEventListener("mouseenter", () => this.showPop());
    this.pop.addEventListener("mouseleave", () => this.hidePop(false));
    this.root.append(this.pop);
  }

  private renderPop(): void {
    const doc = this.doc;
    this.pop.textContent = "";
    const add = (label: string, title: string, fn: (b: HTMLElement) => void, cls = "") => {
      const b = h(doc, "button", {
        class: "glo-pop-btn" + (cls ? ` ${cls}` : ""),
        text: label,
        title,
      });
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        fn(b);
      });
      this.pop.append(b);
    };
    this.pop.append(h(doc, "span", { class: "glo-pop-logo" }, [logoMark(doc, 13)]));
    const source = this.popTarget?.region.text || this.popTarget?.region.query;
    if (source) add("复制", "复制重点原文", (b) => this.copy(b, source));
    if (!this.popTarget?.region.text) return;
    for (const a of getSettings().quickActions) {
      add(a.label, a.mode === "translate" ? "翻译这句话" : a.prompt.slice(0, 80), () =>
        this.runAction(a),
      );
    }
    add("问 AI", "把这句话引用到右侧 AI 侧栏，输入你的问题", () => this.askPanel());
    add(
      "划重点",
      "用本节的代表颜色把这句话保存为高亮批注",
      (b) => void this.highlightSentence(b),
      "glo-pop-mark",
    );
    const mark = this.pop.querySelector(".glo-pop-mark") as HTMLElement;
    mark.style.setProperty("--glo-mark", this.popTarget?.color || this.colors["purple"] || "");
  }

  private showPop(): void {
    if (this.popTimer) {
      clearTimeout(this.popTimer);
      this.popTimer = null;
    }
    if (this.popOpen) return;
    this.renderPop();
    this.pop.hidden = false;
    this.popOpen = true;
    this.placePop();
  }

  private hidePop(now: boolean): void {
    if (this.popTimer) {
      clearTimeout(this.popTimer);
      this.popTimer = null;
    }
    const hide = () => {
      this.popTimer = null;
      this.pop.hidden = true;
      this.popOpen = false;
    };
    if (now) hide();
    else this.popTimer = setTimeout(hide, 350);
  }

  private placePop(): void {
    const gd = this.popTarget;
    const g = this.view.geometry(this.reader);
    if (!gd?.focus.length || !g) return;
    const first = gd.focus[0];
    const last = gd.focus[gd.focus.length - 1];
    if (!first || !last) return;
    const pw = this.pop.offsetWidth || 260;
    const ph = this.pop.offsetHeight || 30;
    let left = Math.min(last.right - pw, g.view.right - pw - 8);
    left = Math.max(g.view.left + 8, Math.max(left, Math.min(first.left, last.left)));
    let top = last.bottom + 8;
    if (top + ph > g.view.bottom - 6) top = first.top - ph - 8;
    this.pop.style.left = `${Math.round(left)}px`;
    this.pop.style.top = `${Math.round(top)}px`;
  }

  private selectionOf(region: AnchorRegion): Selection | null {
    if (!region.text || !region.focus.length) return null;
    const top = region.focus.reduce((m, r) => Math.max(m, r[3] ?? -Infinity), -Infinity);
    const idx =
      region.viewBox && region.viewBox.length >= 4 && region.start !== undefined
        ? sortIndex(
            region.pageIndex,
            region.start,
            (region.viewBox[3] ?? 0) - (region.viewBox[1] ?? 0) - top,
          )
        : undefined;
    const sel: Selection = {
      text: region.text,
      position: { pageIndex: region.pageIndex, rects: region.focus },
      pageLabel: this.view.pageLabel(this.reader, region.pageIndex),
    };
    if (idx !== undefined) sel.sortIndex = idx;
    return sel;
  }

  private popAnchor(): DOMRect {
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
    if (!gd || !region?.text || !region.viewBox || region.start === undefined || !this.reader)
      return;
    btn.setAttribute("disabled", "true");
    btn.textContent = "标注中…";
    try {
      const attachment = Zotero.Items.get(this.reader.itemID);
      const id = gd.nodeId;
      const node = this.shell.treeView.getNode(id);
      const tags = buildOrthogonalTags({
        ...(node?.sectionRef ? { section: node.sectionRef } : {}),
        ...(node?.evidenceType ? { evidence: node.evidenceType } : {}),
        actions: [AI_ASSIST_TAG],
      });
      const comment =
        node?.anchors.find((a) => a.page === region.pageIndex + 1 && a.quote === region.query)
          ?.comment ||
        node?.summary ||
        "";
      await saveRegionHighlight(
        attachment,
        {
          pageIndex: region.pageIndex,
          rects: region.focus,
          text: region.text,
          start: region.start,
          viewBox: region.viewBox,
          pageLabel: await getPageLabel(this.reader, region.pageIndex),
        },
        gd.color,
        tags,
        comment,
      );
      btn.textContent = "✓ 已划重点";
    } catch (e: unknown) {
      Zotero.logError(e);
      btn.textContent = "标注失败";
      btn.removeAttribute("disabled");
    }
  }

  // ------------------------------------------------------------------ 清理销毁

  destroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const t of this.copyTimers) clearTimeout(t);
    this.copyTimers.clear();
    if (this.popupRaf) this.win.cancelAnimationFrame(this.popupRaf);
    if (this.resizeRaf) this.win.cancelAnimationFrame(this.resizeRaf);
    this.popupRaf = 0;
    this.resizeRaf = 0;
    if (this.popTimer) {
      clearTimeout(this.popTimer);
      this.popTimer = null;
    }
    this.detachReaderObserver();
    this.closeMenu();
    this.mountGutter(null);
    this.shell.treeView.destroy();
    this.unbindGutterListeners(this.overlayGutter);
    this.doc.removeEventListener("pointerdown", this.onDocDown, true);
    this.doc.removeEventListener("keydown", this.onMenuKey, true);
    this.nativeSidebar.destroy();
    this.overlay.destroy();
    this.detachViewer();
    this.lightbox.destroy();
    this.view.destroy();
    for (const u of this.unsubs) u();
    this.root.remove();
    this.doc.getElementById("gloss-outline-css")?.remove();
  }
}
