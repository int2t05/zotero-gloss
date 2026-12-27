/**
 * 文章脉络导航栏薄协调器（OutlineGutter）。
 * 视图适配、SVG 叠加层与脉络树视图分别由 `reader-view.ts`、`overlay.ts`、`tree-view.ts` 承担；
 * 本模块仅负责生命周期编排、原生侧栏/左侧停靠布局、头部与菜单交互及事件接线。
 */
import { errorMessage } from "../../../shared/error-message.ts";
import { TOOLBAR_STYLE } from "../../../shared/selection-toolbar";
import { getPref, getSettings, saveSettings, setPref } from "../../platform/config";
import type { ContextTracker, PaperContext } from "../../platform/context";
import { globalEvents } from "../../platform/events";
import type { ModelInfo } from "../../runtime/llm";
import { resolveAnchor, type OutlineService, type OutlineState } from "../outline";
import { outlineToMarkdown, type OutlineAnchor, type PaperOutline } from "../outline-schema";
import { paperKey } from "../../pdf/paper";
import { findReader, getReadingModeButton, toggleReadingMode } from "../../platform/reader-utils";
import { ensureStylesheet, h, showNotice } from "../../platform/ui/dom";
import { logoMark } from "../../platform/ui/mark";
import { bindPointerDrag } from "../../platform/ui/pointer-drag";
import { saveReadingFile } from "../../platform/ui/save-file";
import { isInsideBox } from "./geometry-helpers";
import {
  createModelControls,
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
import { OutlineOverlay } from "./overlay";
import { ReaderViewAdapter } from "./reader-view";
import { OutlineTreeView } from "./tree-view";
import { MAX_W, MIN_PDF_W, MIN_W, type Mode, type OutlineReader } from "./types";

/** 随目标 Document 生命周期整体创建/销毁的侧栏 DOM 壳状态，避免跨 docgroup 手工逐字段清空。 */
interface DocShell {
  doc: Document;
  treeView: OutlineTreeView;
  headEl: HTMLElement | null;
  headSig: string;
  progress: { key: string; el: HTMLElement; stage: HTMLElement; skeleton: HTMLElement } | null;
  think: { el: HTMLElement; body: HTMLElement } | null;
  oneEl: HTMLElement | null;
  renderedKey: string;
}

export class OutlineGutter {
  private win: Window;
  private doc: Document;
  private root!: HTMLElement;
  private overlayGutter!: HTMLElement;
  private gutter!: HTMLElement;
  private resizer!: HTMLElement;
  private menu!: HTMLElement;

  private view = new ReaderViewAdapter();
  private overlay!: OutlineOverlay;
  private shell!: DocShell;
  private nativeSidebar: NativeSidebarHost;

  private ctx: PaperContext | null = null;
  private reader: OutlineReader | null = null;
  private outline: PaperOutline | null = null;
  private mode: Mode = "none";
  private sidebarMounted = false;
  private loadingSince = 0;
  private width = 0;
  private dragging = false;
  private menuKind: "actions" | "model" | "thinking" | null = null;

  /** 跨文档保留的论文级 UI 状态。 */
  private expanded = new Map<string, Set<string>>();
  private seen = new Map<string, Set<string>>();
  private activeId: string | null = null;
  private lastPage = -1;

  private copyTimers = new Set<ReturnType<typeof setTimeout>>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readerObs: { doc: Document; mo: MutationObserver } | null = null;
  private popupRaf = 0;
  private viewerWin: Window | null = null;
  private resizeRaf = 0;
  private unsubs: (() => void)[] = [];

  constructor(
    win: Window,
    private service: OutlineService,
    context: ContextTracker,
  ) {
    this.win = win;
    this.doc = win.document;
    this.build();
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
      onJump: (anchor) => void this.jump(anchor),
      onCopy: (btn, text) => this.copy(btn, text),
      scheduleFrame: (cb) => this.win.requestAnimationFrame(cb),
      cancelFrame: (id) => this.win.cancelAnimationFrame(id),
    });
    return {
      doc,
      treeView,
      headEl: null,
      headSig: "",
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
      const r = this.reader._iframe.getBoundingClientRect();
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
    if (t && (this.menu.contains(t) || this.shell.headEl?.contains(t))) return;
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

  private attach(inputCtx: PaperContext | null): void {
    const reader =
      inputCtx?.source === "reader" && inputCtx.attachmentID != null
        ? (findReader(inputCtx.attachmentID) as OutlineReader | null)
        : null;
    const isPdf = !!(reader && (reader.type === "pdf" || reader._type === "pdf" || !reader.type));
    // 脉络和坐标跟随附件；保留对话和文献上下文的父条目引用。
    const attachment =
      isPdf && inputCtx?.attachmentID != null ? Zotero.Items.get(inputCtx.attachmentID) : null;
    const ctx: PaperContext | null =
      attachment && inputCtx
        ? { ...inputCtx, ref: { libraryID: attachment.libraryID, itemKey: attachment.key } }
        : inputCtx;
    const sameKey =
      reader === this.reader && ctx && this.ctx && paperKey(ctx.ref) === paperKey(this.ctx.ref);
    this.ctx = isPdf ? ctx : null;
    this.reader = isPdf ? reader : null;
    if (!sameKey) {
      this.closeMenu();
      this.overlay.cancelGuide();
      // 侧栏内的脉络树会随阅读器整体重建，且旧文档可能已销毁，不回写索引提示
      if (this.sidebarMounted) this.overlay.removeMarks();
      else this.clearMarks();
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

  private startResize(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = this.resizer;
    const startX = e.clientX;
    const startW = this.width;
    this.dragging = true;
    this.root.classList.add("glo-resizing");
    let raf = 0;
    bindPointerDrag(el, e, {
      onMove: (ev) => {
        this.width = startW + (ev.clientX - startX);
        if (!raf) {
          raf = this.win.requestAnimationFrame(() => {
            raf = 0;
            this.layout();
          });
        }
      },
      onEnd: (ev) => {
        if (raf) {
          this.win.cancelAnimationFrame(raf);
          raf = 0;
        }
        this.dragging = false;
        this.root.classList.remove("glo-resizing");
        this.layout();
        if (ev.type === "pointerup") saveSettings({ outlineWidth: Math.round(this.width) });
      },
    });
  }

  private tick(): void {
    this.syncViewMode(true);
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
    const sb = this.ctx && this.reader ? this.nativeSidebar.sync(this.reader) : null;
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
      return;
    }
    this.mountGutter(null);
    const visible = settings.outlineVisible;
    if (!this.dragging) this.width = this.width || settings.outlineWidth || 300;
    let mode: Mode = "none";
    let width = 0;
    if (g) {
      if (!visible || g.hostWidth <= MIN_W) {
        mode = "none";
      } else {
        const maxW = Math.max(MIN_W, Math.min(MAX_W, g.hostWidth * 0.55, g.hostWidth - MIN_PDF_W));
        width = Math.max(MIN_W, Math.min(maxW, this.width));
        this.width = width;
        mode = "docked";
      }
    }
    this.view.releaseAll(mode === "docked" ? (this.reader ?? undefined) : undefined);
    if (mode === "docked" && this.reader) this.view.reserve(this.reader, width);
    else if (this.reader) this.view.reserve(this.reader, 0);
    this.view.keepViewport(this.reader);

    if (mode !== this.mode) {
      this.mode = mode;
      this.root.setAttribute("data-mode", mode);
      if (mode === "none") this.overlay.cancelGuide();
    }
    const showCard = mode === "docked";
    this.gutter.hidden = !showCard;
    this.resizer.hidden = !showCard;
    if (!g || !showCard) return;

    const height = g.view.bottom - g.view.top - 16;
    const top = g.view.top + 8;
    const cardW = width - 12;
    const left = g.hostLeft + 6;
    this.place(this.gutter, left, top, cardW, height);
    const r = this.gutter.getBoundingClientRect();
    Object.assign(this.resizer.style, {
      left: `${Math.round(left + cardW + 1)}px`,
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

  private openActions(anchor: HTMLElement, status: OutlineState["status"]): void {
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
    this.menu.append(
      createModelControls(this.doc, {
        streaming: status === "loading",
        onModel: () => this.openModelMenu(anchor),
        onThinking: (model) => this.openThinkingMenu(anchor, model),
      }),
    );
    if (status !== "ready") {
      this.placeMenu(anchor, 160);
      return;
    }
    sep();
    if (!this.sidebarMounted) {
      option("复位宽度", () => {
        this.width = 300;
        saveSettings({ outlineWidth: 300 });
        this.layout();
        if (this.ctx) this.render(this.service.state(this.ctx.ref));
      });
      sep();
    }
    option("复制全部", () => {
      if (this.outline) this.copy(anchor, outlineToMarkdown(this.outline, true));
    });
    option("导出 Markdown", () => {
      if (this.outline) {
        void saveReadingFile("文章脉络", "md", outlineToMarkdown(this.outline, true)).catch((e) => {
          try {
            showNotice("导出脉络失败", errorMessage(e), 4000);
          } catch (err) {
            Zotero.logError?.(err);
          }
        });
      }
    });
    sep();
    if (this.marksOn()) {
      option("重新定位重点", () => {
        this.view.clearTargetCache();
        this.clearMarks();
        this.syncMarks();
      });
    }
    option("全部展开 / 折叠", () => this.shell.treeView.toggleAll());
    option("重新分析", () => this.ctx && this.service.generate(this.ctx.ref, true));
    this.placeMenu(anchor, 160);
  }

  private openModelMenu(anchor: HTMLElement): void {
    this.menuKind = "model";
    populateModelMenu(this.doc, this.menu, {
      closeMenu: () => this.closeMenu(),
      reopenMenu: () => {
        if (this.menuKind === "model") this.openModelMenu(anchor);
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
    const hasRmBtn = !!getReadingModeButton(this.reader);
    const detail =
      state.status === "ready"
        ? state.outline.created
        : state.status === "loading"
          ? `${state.stage}|${state.rev || 0}|${state.thinking?.length || 0}`
          : state.status === "error"
            ? state.message
            : "";
    const key = `${pk}|${state.status}|${detail}|${this.view.viewMode}|${hasRmBtn}`;
    if (key === shell.renderedKey) return;
    shell.renderedKey = key;

    const doc = shell.doc;
    const streaming = state.status === "loading";
    this.outline =
      state.status === "ready" ? state.outline : streaming ? state.partial || null : null;
    this.loadingSince = streaming ? state.started : 0;
    const o = this.outline;
    const hasNodes = !!o?.sections.length;

    const headSig = `${pk}|${state.status}|${this.view.viewMode}|${hasRmBtn}`;
    if (shell.headSig !== headSig || !shell.headEl) {
      this.closeMenu();
      shell.headSig = headSig;
      shell.headEl = this.buildHeader(doc, state, hasRmBtn);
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
      shell.treeView.reconcile(pk, o, streaming);
    } else {
      shell.treeView.clear();
    }

    const parts = [
      shell.headEl,
      status,
      think,
      shell.oneEl,
      hasNodes ? shell.treeView.body : null,
    ].filter(Boolean) as HTMLElement[];
    this.setParts(parts);
    this.syncMarks();
  }

  private buildHeader(doc: Document, state: OutlineState, hasRmBtn: boolean): HTMLElement {
    const head = h(doc, "div", { class: "glo-head", style: TOOLBAR_STYLE }, [
      h(doc, "span", { class: "glo-logo" }, [logoMark(doc, 11)]),
      h(doc, "span", { class: "glo-heading", text: "脉络" }),
    ]);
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
      // 文案与开关态由 render 末尾的 syncMarks 写入
      const t = this.btn("重点", "", () => this.toggleMarks());
      t.classList.add("glo-btn-text", "glo-marks-toggle");
      head.append(t);
    }
    const more = this.btn("⋯", "更多操作", () => this.openActions(more, state.status));
    more.setAttribute("aria-label", "脉络操作");
    head.append(more);
    head.append(this.btn("‹", "收起脉络", () => this.setExpanded(false)));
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
    if (!this.outline || (this.mode !== "sidebar" && this.mode !== "docked")) return;
    const page = this.view.currentPageNumber(this.reader);
    if (page < 1 || page === this.lastPage) return;
    this.lastPage = page;
    this.shell.treeView.updateReadingSection(this.outline, page);
  }

  // ------------------------------------------------------------------ 跳转与重点标记

  private async jump(anchor: OutlineAnchor): Promise<void> {
    const reader = this.reader;
    if (!reader) return;
    const region = await resolveAnchor(reader, anchor);
    if (!region || reader !== this.reader) return;
    if (!this.view.jumpTo(reader, region)) return;
    this.overlay.showGuide(reader, region);
  }

  private marksOn(): boolean {
    return !!getPref<boolean>("outlineMarksVisible");
  }

  private toggleMarks(): void {
    this.closeMenu();
    setPref("outlineMarksVisible", !this.marksOn());
    this.syncMarks();
  }

  private syncMarks(): void {
    const o = this.outline;
    const ctx = this.ctx;
    const ready = !!ctx && !!o && this.service.state(ctx.ref).status === "ready";
    if (!ready || !ctx || !o || !this.marksOn() || !this.reader) {
      this.clearMarks();
      this.updateMarksToggle();
      return;
    }
    const key = `${paperKey(ctx.ref)}|${o.created}|${this.view.viewMode}`;
    if (this.overlay.marksKey !== key) {
      this.clearMarks();
      void this.overlay.buildMarks(key, this.reader, o, () => this.paintMarksState());
    }
    // 图层未变时侧栏也可能刚重建，需补回计数与索引状态
    this.paintMarksState();
  }

  private clearMarks(): void {
    const statuses = this.overlay.marksStatuses;
    this.overlay.removeMarks();
    for (const id of statuses.keys()) this.shell.treeView.setChipStatuses(id, []);
  }

  private paintMarksState(): void {
    for (const [id, statuses] of this.overlay.marksStatuses)
      this.shell.treeView.setChipStatuses(id, statuses);
    this.updateMarksToggle();
  }

  /** 图层在即为开启，按钮状态、计数与提示都取自图层。 */
  private updateMarksToggle(): void {
    const toggle = this.shell.headEl?.querySelector(".glo-marks-toggle");
    if (!toggle) return;
    const summary = this.overlay.marksSummary;
    toggle.setAttribute("data-on", String(!!summary));
    toggle.setAttribute("aria-pressed", String(!!summary));
    if (!summary) {
      toggle.textContent = "重点";
      toggle.setAttribute("title", "重点已隐藏，点击显示文中重点句下划线");
      return;
    }
    const reasons = [
      summary.ambiguous ? `重复 ${summary.ambiguous}` : "",
      summary.fallback ? `页首回退 ${summary.fallback}` : "",
    ].filter(Boolean);
    const unlocated = summary.total - summary.found - summary.pending;
    toggle.textContent = `重点 ${summary.found}/${summary.total}`;
    toggle.setAttribute(
      "title",
      `隐藏文中重点句下划线 · 已定位 ${summary.exact} · 近似 ${summary.found - summary.exact} · 未定位 ${unlocated}` +
        (unlocated ? `（${reasons.join("，") || "缺少坐标或未匹配原文"}）` : "") +
        (summary.pending ? ` · 待定位 ${summary.pending}` : ""),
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
    let doc: Document | null = null;
    try {
      doc = this.reader?._iframeWindow?.document || null;
    } catch {
      doc = null;
    }
    if (this.readerObs?.doc === doc) return;
    this.detachReaderObserver();
    if (!doc?.body || !doc.defaultView) {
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
      attributeFilter: ["class", "style", "hidden"],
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
    const els = this.sidebarMounted ? [this.resizer] : [this.gutter, this.resizer];
    if (this.sidebarMounted && this.gutter.style.clipPath) this.gutter.style.clipPath = "";
    this.overlay.updatePopups(this.reader, this.readerObs?.doc || null, this.mode, els);
  }

  private onViewerDown = (e: PointerEvent): void => {
    this.closeMenu();
    const vo = this.view.vo;
    const x = vo.ox + e.clientX * vo.sx;
    const y = vo.oy + e.clientY * vo.sy;
    const hits = this.overlay.marksItems.filter((it) =>
      it.focus.some(
        (b) =>
          isInsideBox(b, x, y, 2) ||
          (x >= b.left && x <= b.right && y >= b.bottom && y <= b.bottom + 4),
      ),
    );
    if (hits.length) {
      const ids = [...new Set(hits.map((it) => it.nodeId))];
      const nextId = ids[(ids.indexOf(this.activeId || "") + 1) % ids.length];
      const target = hits.find((item) => item.nodeId === nextId);
      if (target && this.reader) {
        this.shell.treeView.reveal(target.nodeId);
        this.overlay.showGuide(this.reader, target.region);
        return;
      }
    }
    const gd = this.overlay.activeGuide;
    if (gd && !isInsideBox(gd.box, x, y, 4)) this.overlay.cancelGuide();
  };

  private onViewerResize = (): void => {
    if (this.resizeRaf) return;
    this.resizeRaf = this.win.requestAnimationFrame(() => {
      this.resizeRaf = 0;
      this.layout();
    });
  };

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
    this.view.destroy();
    for (const u of this.unsubs) u();
    this.root.remove();
    this.doc.getElementById("gloss-outline-css")?.remove();
  }
}
