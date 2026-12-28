import assert from "node:assert/strict";
import { describe, it, beforeEach, afterEach } from "node:test";
import {
  NativeSidebarHost,
  SIDEBAR_ACTIVE_ATTR,
  SIDEBAR_HOST_CLASS,
  SIDEBAR_PANEL_ID,
  SIDEBAR_STYLE_ID,
  SIDEBAR_TAB_ID,
  getNativeSidebarOpenState,
  isNativeSidebarSupported,
  setNativeSidebarOpen,
} from "../src/core/outline/ui/native-sidebar.ts";
import type { OutlineReader } from "../src/core/outline/ui/types.ts";

interface FakeClickEvent {
  target: FakeElement;
  preventDefault(): void;
  stopPropagation(): void;
}

// 轻量 DOM 桩，仅覆盖 native-sidebar.ts 使用的接口
class FakeClassList {
  private set = new Set<string>();
  constructor(initial = "") {
    for (const c of initial.split(/\s+/).filter(Boolean)) this.set.add(c);
  }
  add(...names: string[]) {
    for (const n of names) this.set.add(n);
  }
  remove(...names: string[]) {
    for (const n of names) this.set.delete(n);
  }
  contains(name: string) {
    return this.set.has(name);
  }
  toString() {
    return [...this.set].join(" ");
  }
}

class FakeElement {
  id = "";
  type = "";
  tabIndex = 0;
  title = "";
  textContent = "";
  innerHTML = "";
  rel = "";
  href = "";
  classList = new FakeClassList();
  attrs = new Map<string, string>();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  listeners = new Map<string, { fn: (e: FakeClickEvent) => void; capture: boolean }[]>();
  clicked = 0;

  tagName: string;

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  get className() {
    return this.classList.toString();
  }
  set className(v: string) {
    this.classList = new FakeClassList(v);
  }

  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k === "id") this.id = v;
    if (k === "class") this.className = v;
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  hasAttribute(k: string) {
    return this.attrs.has(k);
  }
  append(...nodes: FakeElement[]) {
    for (const n of nodes) {
      if (n.parentElement) n.parentElement.removeChild(n);
      n.parentElement = this;
      this.children.push(n);
    }
  }
  appendChild(node: FakeElement) {
    this.append(node);
    return node;
  }
  removeChild(node: FakeElement) {
    const idx = this.children.indexOf(node);
    if (idx !== -1) this.children.splice(idx, 1);
    node.parentElement = null;
  }
  remove() {
    this.parentElement?.removeChild(this);
  }
  contains(el: FakeElement | null): boolean {
    if (!el) return false;
    if (el === this) return true;
    return this.children.some((c) => c.contains(el));
  }
  closest(selector: string): FakeElement | null {
    if (selector === "button" && this.tagName === "button") return this;
    return this.parentElement?.closest(selector) ?? null;
  }
  addEventListener(type: string, fn: (e: FakeClickEvent) => void, capture = false) {
    const list = this.listeners.get(type) || [];
    list.push({ fn, capture: !!capture });
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (e: FakeClickEvent) => void, capture = false) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(
      type,
      list.filter((x) => !(x.fn === fn && x.capture === !!capture)),
    );
  }
  listenerCount(type: string) {
    return (this.listeners.get(type) || []).length;
  }
  dispatchClick() {
    let prevented = false;
    let stopped = false;
    const ev = {
      target: this,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
    };
    const chain: FakeElement[] = [];
    for (let cur: FakeElement | null = this; cur; cur = cur.parentElement) chain.unshift(cur);
    for (const node of chain) {
      for (const l of node.listeners.get("click") || []) {
        if (l.capture) l.fn(ev);
      }
      if (stopped) break;
    }
    return { prevented, stopped };
  }
  click() {
    this.clicked++;
    this.dispatchClick();
  }
  matches(sel: string): boolean {
    if (sel.startsWith("#")) return this.id === sel.slice(1);
    if (sel.startsWith(".")) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toLowerCase();
  }
  querySelector(sel: string): FakeElement | null {
    const parts = sel.trim().split(/\s+/);
    const search = (root: FakeElement, depth: number): FakeElement | null => {
      const part = parts[depth];
      if (part === undefined) return null;
      for (const child of root.children) {
        if (child.matches(part)) {
          if (depth === parts.length - 1) return child;
          const nested = search(child, depth + 1);
          if (nested) return nested;
        }
        const deep = search(child, depth);
        if (deep) return deep;
      }
      return null;
    };
    return search(this, 0);
  }
}

class FakeDocument {
  head = new FakeElement("head");
  documentElement = new FakeElement("html");
  constructor() {
    this.documentElement.append(this.head);
  }
  createElement(tag: string) {
    return new FakeElement(tag);
  }
  createElementNS(_ns: string, tag: string) {
    return new FakeElement(tag);
  }
  getElementById(id: string): FakeElement | null {
    return this.documentElement.querySelector(`#${id}`);
  }
  querySelector(sel: string): FakeElement | null {
    return this.documentElement.querySelector(sel);
  }
}

function createFakeReader(opts: { sidebarOpen?: boolean; withContainer?: boolean } = {}) {
  const doc = new FakeDocument();
  const state = { sidebarOpen: opts.sidebarOpen ?? true };
  const mountSidebar = () => {
    const container = new FakeElement("div");
    container.id = "sidebarContainer";
    const toolbar = new FakeElement("div");
    toolbar.className = "sidebar-toolbar";
    const start = new FakeElement("div");
    start.className = "start";
    const viewAnnotations = new FakeElement("button");
    viewAnnotations.id = "viewAnnotations";
    viewAnnotations.className = "toolbar-button active";
    start.append(viewAnnotations);
    toolbar.append(start);
    const content = new FakeElement("div");
    content.id = "sidebarContent";
    const annView = new FakeElement("div");
    annView.id = "annotationsView";
    annView.className = "viewWrapper";
    content.append(annView);
    container.append(toolbar, content);
    doc.documentElement.append(container);
    return { container, start, content, viewAnnotations };
  };
  const unmountSidebar = () => {
    doc.getElementById("sidebarContainer")?.remove();
  };
  const initial = opts.withContainer === false ? null : mountSidebar();
  const rawReader = {
    itemID: 1,
    type: "pdf",
    _iframeWindow: { document: doc },
    _internalReader: {
      _state: state,
      toggleSidebar(open?: boolean) {
        state.sidebarOpen = open === undefined ? !state.sidebarOpen : open;
        if (state.sidebarOpen && !doc.getElementById("sidebarContainer")) mountSidebar();
        else if (!state.sidebarOpen) unmountSidebar();
      },
    },
  };
  return {
    reader: rawReader as unknown as OutlineReader,
    toggleSidebar: (open?: boolean) => rawReader._internalReader.toggleSidebar(open),
    doc,
    state,
    initial,
    mountSidebar,
    unmountSidebar,
  };
}

describe("NativeSidebarHost", () => {
  const hadBuildId = Object.hasOwn(globalThis, "__BUILD_ID__");
  const origBuildId: unknown = Reflect.get(globalThis, "__BUILD_ID__");
  const hadZotero = Object.hasOwn(globalThis, "Zotero");
  const origZotero: unknown = Reflect.get(globalThis, "Zotero");
  let fakeZotero: { Reader: { _readers: OutlineReader[] } };

  beforeEach(() => {
    fakeZotero = { Reader: { _readers: [] } };
    Reflect.set(globalThis, "__BUILD_ID__", "test");
    Reflect.set(globalThis, "Zotero", fakeZotero);
  });

  afterEach(() => {
    if (hadBuildId) Reflect.set(globalThis, "__BUILD_ID__", origBuildId);
    else Reflect.deleteProperty(globalThis, "__BUILD_ID__");
    if (hadZotero) Reflect.set(globalThis, "Zotero", origZotero);
    else Reflect.deleteProperty(globalThis, "Zotero");
  });

  it("向原生左侧边栏注入标签按钮与面板并正确切换激活态", () => {
    const events: Array<{ reader: OutlineReader; active: boolean }> = [];
    const host = new NativeSidebarHost({
      onActiveChange: (reader, active) => events.push({ reader, active }),
    });
    const { reader, doc, initial } = createFakeReader();
    assert.ok(initial);

    const res1 = host.sync(reader);
    assert.equal(res1.supported, true);
    assert.equal(res1.open, true);
    assert.equal(res1.active, false);
    assert.equal(res1.panel, null);

    const tabBtn = doc.getElementById(SIDEBAR_TAB_ID);
    const panel = doc.getElementById(SIDEBAR_PANEL_ID);
    assert.ok(tabBtn);
    assert.ok(panel);
    assert.equal(tabBtn.getAttribute("role"), "tab");
    assert.equal(tabBtn.getAttribute("aria-controls"), SIDEBAR_PANEL_ID);
    assert.ok(panel.classList.contains(SIDEBAR_HOST_CLASS));
    assert.ok(panel.classList.contains("hidden"));
    assert.ok(doc.getElementById(SIDEBAR_STYLE_ID));

    // 点击「脉络」标签激活
    const clickGloss = tabBtn.dispatchClick();
    assert.equal(clickGloss.prevented, true);
    assert.equal(clickGloss.stopped, true);
    assert.equal(host.isActive(reader), true);
    assert.equal(initial.container.getAttribute(SIDEBAR_ACTIVE_ATTR), "true");
    assert.equal(tabBtn.getAttribute("aria-selected"), "true");
    assert.equal(panel.classList.contains("hidden"), false);
    assert.equal(events.length, 1);
    assert.ok(events[0] !== undefined);
    assert.equal(events[0].active, true);

    // 点击原生「批注」标签切回原生视图
    initial.viewAnnotations.dispatchClick();
    assert.equal(host.isActive(reader), false);
    assert.equal(initial.container.getAttribute(SIDEBAR_ACTIVE_ATTR), null);
    assert.equal(tabBtn.getAttribute("aria-selected"), "false");
    assert.equal(panel.classList.contains("hidden"), true);
    assert.equal(events.length, 2);
    assert.ok(events[1] !== undefined);
    assert.equal(events[1].active, false);

    host.destroy();
  });

  it("原生侧栏收起卸载后重开可自动重注入并恢复激活态", () => {
    const host = new NativeSidebarHost({ onActiveChange: () => {} });
    const { reader, doc, mountSidebar, unmountSidebar } = createFakeReader();

    host.setActive(reader, true);
    assert.ok(doc.getElementById(SIDEBAR_TAB_ID));

    // 模拟 React 在 sidebarOpen=false 时卸载 #sidebarContainer
    unmountSidebar();
    const resClosed = host.sync(reader);
    assert.equal(resClosed.supported, true);
    assert.equal(resClosed.active, true);
    assert.equal(resClosed.panel, null);

    // 模拟重新打开原生侧栏
    const remounted = mountSidebar();
    const resReopen = host.sync(reader);
    assert.equal(resReopen.supported, true);
    assert.equal(resReopen.active, true);
    assert.ok(resReopen.panel);
    assert.equal(remounted.container.getAttribute(SIDEBAR_ACTIVE_ATTR), "true");
    assert.equal(doc.getElementById(SIDEBAR_PANEL_ID)?.classList.contains("hidden"), false);

    host.destroy();
  });

  it("多阅读器标签页状态隔离且 destroy 彻底清理 DOM 与监听", () => {
    const host = new NativeSidebarHost({ onActiveChange: () => {} });
    const a = createFakeReader();
    const b = createFakeReader();
    const initialA = a.initial;
    const initialB = b.initial;
    assert.ok(initialA);
    assert.ok(initialB);
    fakeZotero.Reader._readers = [a.reader, b.reader];

    host.syncAll();
    host.setActive(a.reader, true);
    assert.equal(host.isActive(a.reader), true);
    assert.equal(host.isActive(b.reader), false);
    assert.equal(initialA.start.listenerCount("click"), 1);
    assert.equal(initialB.start.listenerCount("click"), 1);

    // 模拟关闭标签页 a：syncAll 应卸载其监听并裁剪文档引用
    fakeZotero.Reader._readers = [b.reader];
    host.syncAll();
    assert.equal(initialA.start.listenerCount("click"), 0);
    assert.equal(initialB.start.listenerCount("click"), 1);

    // ensureSidebarStyle 已注入共享样式 gloss-tokens-css。
    assert.ok(b.doc.getElementById("gloss-tokens-css"));

    host.destroy();
    for (const [r, init] of [[b, initialB]] as const) {
      assert.equal(init.start.listenerCount("click"), 0);
      assert.equal(r.doc.getElementById(SIDEBAR_TAB_ID), null);
      assert.equal(r.doc.getElementById(SIDEBAR_PANEL_ID), null);
      assert.equal(r.doc.getElementById(SIDEBAR_STYLE_ID), null);
      assert.equal(r.doc.getElementById("gloss-outline-css"), null);
      assert.ok(
        r.doc.getElementById("gloss-tokens-css"),
        "destroy 不应移除共享样式 gloss-tokens-css",
      );
      assert.equal(init.container.getAttribute(SIDEBAR_ACTIVE_ATTR), null);
    }
  });

  it("宿主不兼容（无 _state.sidebarOpen 且无 #sidebarContainer）时返回 unsupported", () => {
    const host = new NativeSidebarHost({ onActiveChange: () => {} });
    const doc = new FakeDocument();
    const legacyReader = {
      itemID: 1,
      type: "pdf",
      _iframeWindow: { document: doc },
      _internalReader: {},
    } as unknown as OutlineReader;
    assert.equal(getNativeSidebarOpenState(legacyReader), null);
    assert.equal(isNativeSidebarSupported(legacyReader), false);
    const res = host.sync(legacyReader);
    assert.equal(res.supported, false);
    assert.equal(res.panel, null);
  });

  it("首次折叠预选脉络，原生按钮同步开关，显式切换后保留原生标签", () => {
    const host = new NativeSidebarHost({ onActiveChange: () => {} });
    const { reader, toggleSidebar, state, doc } = createFakeReader({
      sidebarOpen: false,
      withContainer: false,
    });
    const toggle = new FakeElement("button");
    toggle.id = "sidebarToggle";
    let clicks = 0;
    toggle.addEventListener(
      "click",
      () => {
        clicks++;
        toggleSidebar();
      },
      true,
    );
    doc.documentElement.append(toggle);
    host.sync(reader);
    toggle.click();
    assert.ok(host.sync(reader).panel);
    const viewAnnotations = doc.getElementById("viewAnnotations");
    assert.ok(viewAnnotations);
    viewAnnotations.click();
    host.setExpanded(reader, true);
    host.setExpanded(reader, false);
    assert.equal(state.sidebarOpen, true);
    assert.equal(host.sync(reader).active, false);
    toggle.click();
    host.sync(reader);
    toggle.click();
    assert.equal(host.sync(reader).active, false);
    toggle.click();
    host.setExpanded(reader, true);
    assert.ok(host.sync(reader).panel);
    host.setExpanded(reader, false);
    assert.equal(state.sidebarOpen, false);
    assert.equal(clicks, 6);
    host.destroy();
  });

  it("无原生按钮时回退到 toggleSidebar", () => {
    const { reader, state } = createFakeReader({ sidebarOpen: false, withContainer: false });
    assert.equal(setNativeSidebarOpen(reader, true), true);
    assert.equal(state.sidebarOpen, true);
    assert.equal(setNativeSidebarOpen(reader, false), true);
    assert.equal(state.sidebarOpen, false);
  });
});
