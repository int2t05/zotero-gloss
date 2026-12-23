/**
 * 将文章脉络接入 Zotero 阅读器原生左侧边栏标签栏（与缩略图 / 批注 / 目录并列）。
 *
 * 注意：经检查 Zotero 10 `chrome/content/zotero/xpcom/reader.js`，
 * `Zotero.Reader.registerEventListener` 未提供原生左侧边栏自定义 tab 的公开 API，
 * 仅支持 `renderToolbar` / `renderSidebarAnnotationHeader` 等有限钩子。
 * 因此此处以最小侵入 DOM 钩子挂载到 `#sidebarContainer`：
 * - 使用父容器属性 `data-gloss-active="true"` + 作用域 CSS 切换视图，避免与 React 虚拟 DOM 冲突；
 * - 当原生侧栏收起（React 卸载 `#sidebarContainer`）后重开时，通过 `sync(reader)` 自动重注入并恢复激活态；
 * - 若宿主版本不提供兼容的原生侧栏结构（无 `_state.sidebarOpen` 且无 `#sidebarContainer`），返回 unsupported 以走兼容回退。
 */
export const SIDEBAR_TAB_ID = "viewGlossOutline";
export const SIDEBAR_PANEL_ID = "glossOutlineView";
export const SIDEBAR_STYLE_ID = "gloss-native-sidebar-css";
export const SIDEBAR_HOST_CLASS = "glo-sidebar-host";
export const SIDEBAR_ACTIVE_ATTR = "data-gloss-active";

/** 与原生工具栏一致的 16×16 细线单色描边图标（`currentColor`）。 */
export const SIDEBAR_ICON_SVG =
  '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M3 3.5h10"/><path d="M3 8h3"/><path d="M6 8v4h2"/><path d="M8 8h5"/><path d="M8 12h5"/>' +
  "</svg>";

const SIDEBAR_CSS = `
#${SIDEBAR_TAB_ID} {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  /* 无论 Zotero React 何时异步挂载大纲/书签按钮，脉络图标始终固定在原生图标组最右侧 */
  order: 999;
}
#${SIDEBAR_PANEL_ID} {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  box-sizing: border-box;
}
#${SIDEBAR_PANEL_ID}.hidden {
  display: none;
}
#sidebarContainer[${SIDEBAR_ACTIVE_ATTR}="true"] > :is(#j-outline-toolbar, #j-bookmark-toolbar),
#sidebarContainer[${SIDEBAR_ACTIVE_ATTR}="true"] > #sidebarContent > :is(.viewWrapper, #jasminum-outline, #jasminum-bookmarks):not(#${SIDEBAR_PANEL_ID}) {
  display: none !important;
}
#sidebarContainer[${SIDEBAR_ACTIVE_ATTR}="true"] #${SIDEBAR_PANEL_ID} {
  display: flex !important;
}
#sidebarContainer[${SIDEBAR_ACTIVE_ATTR}="true"] .sidebar-toolbar .end {
  display: none !important;
}
#sidebarContainer[${SIDEBAR_ACTIVE_ATTR}="true"] .sidebar-toolbar .start .toolbar-button:not(#${SIDEBAR_TAB_ID}) {
  background-color: transparent !important;
  color: var(--fill-secondary, inherit);
}
#sidebarContainer[${SIDEBAR_ACTIVE_ATTR}="true"] #${SIDEBAR_TAB_ID} {
  background-color: var(--fill-quarternary, var(--fill-quinary, rgba(127, 127, 127, 0.16)));
  color: var(--fill-primary, inherit);
}
#${SIDEBAR_TAB_ID}:not(.active) {
  color: var(--fill-secondary, inherit);
}
`.trim();

export interface NativeSidebarCallbacks {
  /** 用户在原生侧栏点击「脉络」标签或原生标签导致激活态变化时触发。 */
  onActiveChange(reader: any, active: boolean): void;
}

export interface NativeSidebarSyncResult {
  /** 宿主是否支持原生左侧边栏扩展（false 时调用方回退到旧悬浮/停靠模式）。 */
  supported: boolean;
  /** 当前阅读器的原生左侧边栏是否处于展开状态。 */
  open: boolean;
  /** 当前阅读器的「脉络」标签是否处于激活状态。 */
  active: boolean;
  /** 若当前已挂载且激活，返回供渲染容器挂载的面板节点。 */
  panel: HTMLElement | null;
}

interface BoundListener {
  tablist: Element;
  onClick: (e: Event) => void;
}

function getReaderDoc(reader: any): Document | null {
  try {
    return (reader?._iframeWindow?.document as Document | undefined) || null;
  } catch {
    return null;
  }
}

function waiveObj(x: any): any {
  return x && x.wrappedJSObject ? x.wrappedJSObject : x;
}

function ensureSheet(doc: Document, id: string, href: string): void {
  if (doc.getElementById(id)) return;
  const link = doc.createElement("link");
  link.id = id;
  link.rel = "stylesheet";
  const v = typeof __BUILD_ID__ !== "undefined" ? __BUILD_ID__ : "dev";
  link.href = `${href}?v=${v}`;
  (doc.head || doc.documentElement)?.append(link);
}

function ensureSidebarStyle(doc: Document): void {
  ensureSheet(doc, "gloss-tokens-css", "chrome://gloss/content/tokens.css");
  ensureSheet(doc, "gloss-outline-css", "chrome://gloss/content/outline.css");
  if (doc.getElementById(SIDEBAR_STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = SIDEBAR_STYLE_ID;
  style.textContent = SIDEBAR_CSS;
  (doc.head || doc.documentElement)?.append(style);
}

/** 获取阅读器原生左侧边栏的展开状态；未知返回 null。 */
export function getNativeSidebarOpenState(reader: any): boolean | null {
  try {
    const ir = waiveObj(reader?._internalReader);
    const state = waiveObj(ir?._state);
    if (typeof state?.sidebarOpen === "boolean") return state.sidebarOpen;
  } catch {
    // ignore cross-frame errors
  }
  const doc = getReaderDoc(reader);
  if (doc?.getElementById("sidebarContainer")) return true;
  return null;
}

/** 判断阅读器是否具备可接入的原生左侧边栏机制。 */
export function isNativeSidebarSupported(reader: any): boolean {
  if (!reader) return false;
  if (getNativeSidebarOpenState(reader) !== null) return true;
  const doc = getReaderDoc(reader);
  return !!doc?.querySelector("#sidebarContainer .sidebar-toolbar .start");
}

/** 打开或关闭 Zotero 阅读器原生左侧边栏。 */
export function setNativeSidebarOpen(reader: any, open: boolean): boolean {
  if (getNativeSidebarOpenState(reader) === open) return true;
  try {
    // 原生点击还通知 Zotero 同步布局和跨标签状态，并触发茉莉花的挂载监听。
    const button = getReaderDoc(reader)?.getElementById("sidebarToggle");
    if (button) {
      button.click();
      return true;
    }
    const ir = waiveObj(reader?._internalReader);
    if (typeof ir?.toggleSidebar !== "function") return false;
    ir.toggleSidebar(open);
    return true;
  } catch {
    return false;
  }
}

export class NativeSidebarHost {
  // borrowed 表示临时使用已展开的侧栏，退出时应还原原视图。
  private selection = new WeakMap<object, "native" | "gloss" | "borrowed">();
  private listeners = new Map<object, BoundListener>();
  private trackedDocs = new Map<object, Document>();

  private callbacks: NativeSidebarCallbacks;

  constructor(callbacks: NativeSidebarCallbacks) {
    this.callbacks = callbacks;
  }

  /** 判断指定阅读器当前是否激活了「脉络」原生侧栏标签。 */
  isActive(reader: any): boolean {
    const mode = this.selection.get(reader);
    return mode === "gloss" || mode === "borrowed";
  }

  /** 为所有已打开的 PDF 阅读器预注入标签按钮，保证切换标签页时图标立即可见。 */
  syncAll(): void {
    const readers: any[] = typeof Zotero !== "undefined" ? Zotero.Reader?._readers || [] : [];
    const alive = new Set<object>(readers);
    for (const [reader] of [...this.listeners]) {
      if (!alive.has(reader)) this.detachReaderListener(reader);
    }
    for (const [reader] of [...this.trackedDocs]) {
      if (!alive.has(reader)) {
        this.detachReaderListener(reader);
        this.trackedDocs.delete(reader);
      }
    }
    for (const reader of readers) {
      if (reader && (reader.type === "pdf" || reader._type === "pdf" || !reader.type)) {
        this.sync(reader);
      }
    }
  }

  /** 确保指定阅读器的原生左侧边栏中已注入「脉络」标签与面板，并返回当前状态。 */
  sync(reader: any): NativeSidebarSyncResult {
    const doc = getReaderDoc(reader);
    const openState = getNativeSidebarOpenState(reader);
    if (!reader || !doc) {
      return { supported: openState !== null, open: !!openState, active: this.isActive(reader), panel: null };
    }

    // 首次遇到折叠的阅读器时预选脉络，后续保留用户显式选择的标签。
    if (openState !== null && !this.selection.has(reader)) {
      this.selection.set(reader, openState ? "native" : "gloss");
    }
    if (openState !== null && doc.head && this.trackedDocs.get(reader) !== doc) {
      ensureSidebarStyle(doc);
      this.trackedDocs.set(reader, doc);
    }

    const container = doc.getElementById("sidebarContainer");
    const tablist = container?.querySelector(".sidebar-toolbar .start") || null;
    const content = container?.querySelector("#sidebarContent") || null;

    if (!container || !tablist || !content) {
      this.detachReaderListener(reader);
      return {
        supported: openState !== null,
        open: openState === true,
        active: this.isActive(reader),
        panel: null,
      };
    }

    let tabBtn = tablist.querySelector(`#${SIDEBAR_TAB_ID}`) as HTMLButtonElement | null;
    if (!tabBtn) {
      tabBtn = doc.createElement("button");
      tabBtn.id = SIDEBAR_TAB_ID;
      tabBtn.type = "button";
      tabBtn.className = "toolbar-button";
      tabBtn.tabIndex = -1;
      tabBtn.title = "文章脉络";
      tabBtn.setAttribute("aria-label", "文章脉络");
      tabBtn.setAttribute("role", "tab");
      tabBtn.setAttribute("aria-controls", SIDEBAR_PANEL_ID);
      tabBtn.setAttribute("aria-selected", "false");
      tabBtn.innerHTML = SIDEBAR_ICON_SVG;
      tablist.append(tabBtn);
    }

    let panel = content.querySelector(`#${SIDEBAR_PANEL_ID}`) as HTMLElement | null;
    if (!panel) {
      panel = doc.createElement("div");
      panel.id = SIDEBAR_PANEL_ID;
      panel.className = `viewWrapper ${SIDEBAR_HOST_CLASS} hidden`;
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", SIDEBAR_TAB_ID);
      content.append(panel);
    }

    this.bindTablistListener(reader, tablist);
    this.applyActiveDOM(container, tabBtn, panel, this.isActive(reader));

    return {
      supported: true,
      open: openState ?? true,
      active: this.isActive(reader),
      panel: this.isActive(reader) ? panel : null,
    };
  }

  /** 设置指定阅读器的「脉络」标签激活态并立即同步 DOM。 */
  setActive(reader: any, active: boolean, notify = false): NativeSidebarSyncResult {
    if (!reader) return { supported: false, open: false, active: false, panel: null };
    if (!active) this.selection.set(reader, "native");
    else if (!this.isActive(reader)) {
      this.selection.set(reader, getNativeSidebarOpenState(reader) ? "borrowed" : "gloss");
    }
    const res = this.sync(reader);
    if (notify) this.callbacks.onActiveChange(reader, active);
    return res;
  }

  /** 只在借用已打开的侧栏时切回原视图，折叠本身不改变选中的标签。 */
  setExpanded(reader: any, expanded: boolean): void {
    if (expanded) {
      if (getNativeSidebarOpenState(reader)) {
        this.setActive(reader, true);
      } else {
        const previous = this.selection.get(reader) ?? "native";
        this.selection.set(reader, "gloss");
        if (!setNativeSidebarOpen(reader, true)) this.selection.set(reader, previous);
      }
    } else if (this.selection.get(reader) === "borrowed") {
      this.setActive(reader, false);
    } else if (this.isActive(reader)) {
      setNativeSidebarOpen(reader, false);
    }
  }

  private applyActiveDOM(container: Element, tabBtn: Element, panel: HTMLElement, active: boolean): void {
    // 严格幂等更新：避免每次 sync() 无条件写属性/class 触发阅读器 MutationObserver 死循环
    if (active) {
      if (container.getAttribute(SIDEBAR_ACTIVE_ATTR) !== "true") {
        container.setAttribute(SIDEBAR_ACTIVE_ATTR, "true");
      }
      if (!tabBtn.classList.contains("active")) tabBtn.classList.add("active");
      if (tabBtn.getAttribute("aria-selected") !== "true") {
        tabBtn.setAttribute("aria-selected", "true");
      }
      if (panel.classList.contains("hidden")) panel.classList.remove("hidden");
    } else {
      if (container.hasAttribute(SIDEBAR_ACTIVE_ATTR)) {
        container.removeAttribute(SIDEBAR_ACTIVE_ATTR);
      }
      if (tabBtn.classList.contains("active")) tabBtn.classList.remove("active");
      if (tabBtn.getAttribute("aria-selected") !== "false") {
        tabBtn.setAttribute("aria-selected", "false");
      }
      if (!panel.classList.contains("hidden")) panel.classList.add("hidden");
    }
  }

  private bindTablistListener(reader: any, tablist: Element): void {
    const existing = this.listeners.get(reader);
    if (existing && existing.tablist === tablist) return;
    if (existing) this.detachReaderListener(reader);

    const onClick = (e: Event) => {
      const target = e.target as Element | null;
      const btn = target?.closest?.("button") as HTMLButtonElement | null;
      if (!btn || !tablist.contains(btn)) return;
      if (btn.id === SIDEBAR_TAB_ID) {
        e.preventDefault();
        e.stopPropagation();
        if (!this.isActive(reader)) {
          this.setActive(reader, true, true);
        }
        return;
      }
      if (this.isActive(reader)) {
        this.setActive(reader, false, true);
      }
    };

    tablist.addEventListener("click", onClick, true);
    this.listeners.set(reader, { tablist, onClick });
  }

  private detachReaderListener(reader: any): void {
    const bound = this.listeners.get(reader);
    if (!bound) return;
    try {
      bound.tablist.removeEventListener("click", bound.onClick, true);
    } catch {
      // reader document already gone
    }
    this.listeners.delete(reader);
  }

  /** 移除所有阅读器中注入的标签按钮、面板、样式及事件监听。 */
  destroy(): void {
    for (const [reader] of [...this.listeners]) {
      this.detachReaderListener(reader);
    }
    const docs = new Set<Document>(this.trackedDocs.values());
    const readers: any[] = typeof Zotero !== "undefined" ? Zotero.Reader?._readers || [] : [];
    for (const reader of readers) {
      const doc = getReaderDoc(reader);
      if (doc) docs.add(doc);
    }
    for (const doc of docs) {
      try {
        doc.getElementById("sidebarContainer")?.removeAttribute(SIDEBAR_ACTIVE_ATTR);
        doc.getElementById(SIDEBAR_TAB_ID)?.remove();
        doc.getElementById(SIDEBAR_PANEL_ID)?.remove();
        doc.getElementById(SIDEBAR_STYLE_ID)?.remove();
        doc.getElementById("gloss-outline-css")?.remove();
        doc.getElementById("gloss-tokens-css")?.remove();
      } catch {
        // document already unloaded
      }
    }
    this.trackedDocs.clear();
  }
}
