import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild";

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
  toggle(name: string, force?: boolean) {
    const next = force === undefined ? !this.set.has(name) : force;
    if (next) this.set.add(name);
    else this.set.delete(name);
    return next;
  }
  toString() {
    return [...this.set].join(" ");
  }
}

class FakeStyle {
  opacity = "";
  private map = new Map<string, string>();
  setProperty(k: string, v: string) {
    this.map.set(k, v);
  }
  getPropertyValue(k: string) {
    return this.map.get(k) ?? "";
  }
}

class FakeElement {
  ownerDocument: FakeDocument;
  tagName: string;
  hidden = false;
  scrolled?: ScrollIntoViewOptions;
  scrollIntoView(options: ScrollIntoViewOptions) {
    this.scrolled = options;
  }
  classList = new FakeClassList();
  style = new FakeStyle();
  attrs = new Map<string, string>();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  listeners = new Map<string, Array<(e: unknown) => void>>();
  private _text = "";

  constructor(ownerDocument: FakeDocument, tagName: string) {
    this.ownerDocument = ownerDocument;
    this.tagName = tagName.toLowerCase();
  }

  get className() {
    return this.classList.toString();
  }
  set className(v: string) {
    this.classList = new FakeClassList(v);
  }

  get id() {
    return this.getAttribute("id") ?? "";
  }
  set id(v: string) {
    this.setAttribute("id", v);
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this._text = v;
    this.children = [];
  }

  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  get lastElementChild(): FakeElement | null {
    return this.children[this.children.length - 1] ?? null;
  }

  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k === "class") this.className = v;
    if (k === "hidden") this.hidden = true;
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string) {
    return this.attrs.has(k);
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
    if (k === "hidden") this.hidden = false;
  }
  append(...nodes: Array<FakeElement | string>) {
    for (const n of nodes) {
      if (typeof n === "string") {
        this._text += n;
        continue;
      }
      if (n.parentElement) n.parentElement.removeChild(n);
      n.parentElement = this;
      this.children.push(n);
    }
  }
  insertBefore(node: FakeElement, ref: FakeElement | null) {
    if (node.parentElement) node.parentElement.removeChild(node);
    node.parentElement = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx === -1) this.children.push(node);
    else this.children.splice(idx, 0, node);
    return node;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  appendChild(node: FakeElement) {
    this.append(node);
  }
  removeEventListener() {}
  removeChild(node: FakeElement) {
    const idx = this.children.indexOf(node);
    if (idx !== -1) this.children.splice(idx, 1);
    node.parentElement = null;
  }
  remove() {
    this.parentElement?.removeChild(this);
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  click() {
    const ev = {
      target: this,
      stopPropagation() {},
      preventDefault() {},
    };
    for (const fn of this.listeners.get("click") ?? []) fn(ev);
  }
  matches(sel: string): boolean {
    const [ancestor, descendant] = sel.split(" ");
    if (ancestor && descendant) {
      let p = this.parentElement;
      while (p && !p.matches(ancestor)) p = p.parentElement;
      return !!p && this.matches(descendant);
    }
    if (sel.startsWith(".")) return this.classList.contains(sel.slice(1));
    if (sel.startsWith("#")) return this.getAttribute("id") === sel.slice(1);
    return this.tagName === sel.toLowerCase();
  }
  querySelectorAll(sel: string): FakeElement[] {
    const trimmed = sel.trim();
    if (trimmed.startsWith(":scope > ")) {
      const part = trimmed.slice(":scope > ".length).trim();
      return this.children.filter((c) => c.matches(part));
    }
    const out: FakeElement[] = [];
    const walk = (root: FakeElement) => {
      for (const child of root.children) {
        if (child.matches(trimmed)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): FakeElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

class FakeDocument {
  documentElement = new FakeElement(this, "html");
  getElementById(id: string) {
    return this.documentElement.querySelector("#" + id);
  }
  addEventListener() {}
  removeEventListener() {}
  createdCount = 0;
  createElementNS(_ns: string, tag: string) {
    this.createdCount++;
    return new FakeElement(this, tag);
  }
  createElement(tag: string) {
    this.createdCount++;
    return new FakeElement(this, tag);
  }
}

function loadOutlineModule(name: string, Zotero?: unknown) {
  const { outputFiles } = buildSync({
    entryPoints: [`src/core/outline/ui/${name}.ts`],
    bundle: true,
    format: "cjs",
    write: false,
  });
  const outFile = outputFiles[0];
  assert.ok(outFile !== undefined);
  return new Function(
    "module",
    "Zotero",
    "setInterval",
    "Components",
    outFile.text + "\nreturn module.exports",
  )({}, Zotero, () => 0, { utils: { cloneInto: (value: unknown) => value } });
}

function makeCallbacks() {
  const expanded = new Map<string, Set<string>>();
  const seen = new Map<string, Set<string>>();
  return {
    getExpandedSet(pk: string) {
      let s = expanded.get(pk);
      if (!s) {
        s = new Set();
        expanded.set(pk, s);
      }
      return s;
    },
    getSeenSet(pk: string) {
      let s = seen.get(pk);
      if (!s) {
        s = new Set();
        seen.set(pk, s);
      }
      return s;
    },
    getActiveId: () => null,
    onSelect: () => {},
    onJump: () => {},
    onCopy: () => {},
    scheduleFrame: () => 0,
    cancelFrame: () => {},
  };
}

test("点击索引和标题只标出实际跳转的锚点", () => {
  const { OutlineTreeView } = loadOutlineModule("tree-view");
  const pages: number[] = [];
  const view = new OutlineTreeView(new FakeDocument(), {
    ...makeCallbacks(),
    onSelect: (id: string) => view.applyActive(id),
    onJump: ({ page }: { page: number }) => pages.push(page),
  });
  view.reconcile(
    "paper",
    {
      relations: [],
      sections: [
        {
          id: "a",
          title: "摘要",
          children: [],
          anchors: [{ page: 1 }, { page: 2, quote: "原文" }],
        },
      ],
    },
    false,
  );
  const row = view.getRow("a").firstElementChild;
  const [first, second] = view.getChipElements("a");
  first.click();
  assert.equal(first.getAttribute("aria-current"), "location");
  row.click();
  assert.equal(first.getAttribute("aria-current"), null);
  assert.equal(second.getAttribute("aria-current"), "location");
  assert.deepEqual(pages, [1, 2]);
  view.applyActive(null);
  assert.equal(second.getAttribute("aria-current"), null);
});

test("OutlineTreeView 原地渲染 sectionRef 与 evidenceType，忽略旧核查卡字段", () => {
  const { OutlineTreeView } = loadOutlineModule("tree-view");
  const doc = new FakeDocument();
  const view = new OutlineTreeView(doc as unknown as Document, makeCallbacks());
  const outline = {
    version: 1,
    kind: "survey",
    oneLine: "综述测试",
    model: "test",
    created: 0,
    relations: [],
    sections: [
      {
        id: "sec:taxonomy",
        key: "taxonomy",
        title: "研究分支",
        summary: "主线分类",
        period: "ChatGPT/LLM 之前",
        sectionRef: "IV.A",
        evidenceType: "实验事实",
        anchors: [{ page: 2, quote: "taxonomy quote" }],
        children: [],
      },
      {
        id: "sec:scope",
        key: "scope",
        title: "领域与范围",
        summary: "覆盖范围",
        anchors: [],
        children: [],
      },
    ],
    surveyAudit: {
      reviewType: "systematic",
      searchScope: "2018-2025 IEEE/ACM",
      biasNote: "少量自引需关注",
    },
    readingList: [
      {
        citation: "Vaswani et al., 2017",
        reason: "奠基性架构",
        priority: "high",
      },
    ],
    readingCheck: {
      fiveC: { category: "控制论文" },
      sixQuestions: ["核心假设是否成立？"],
    },
  };

  view.reconcile("pk-survey", outline, false);
  const body = view.body as unknown as FakeElement;
  assert.ok(doc.createdCount > 0);
  assert.equal(body.ownerDocument, doc);

  const taxRow = view.getRow("sec:taxonomy") as unknown as FakeElement;
  assert.equal(taxRow.style.getPropertyValue("--sec"), "");
  const title = taxRow.querySelector(".glo-title");
  assert.ok(title);
  assert.ok(title.querySelector(".glo-copy-branch"));
  assert.doesNotMatch(title.textContent, /ChatGPT|IV\.A|实验事实/);
  assert.equal(taxRow.querySelector(".glo-badges")?.textContent, "ChatGPT/LLM 之前IV.A实验事实");
  assert.equal(taxRow.querySelector(".glo-evidence")?.textContent, "实验事实");

  const scopeRow = view.getRow("sec:scope") as unknown as FakeElement;
  assert.equal(scopeRow.querySelector(".glo-badges")?.textContent, "");
  assert.equal(scopeRow.querySelector(".glo-sec-ref"), null);
  assert.equal(scopeRow.querySelector(".glo-evidence"), null);

  view.reveal("sec:taxonomy");
  assert.equal(taxRow.firstElementChild?.scrolled?.block, "center");
  assert.ok(taxRow.classList.contains("glo-flash"));
  view.reveal("sec:scope");
  assert.ok(!taxRow.classList.contains("glo-flash"));
  assert.ok(scopeRow.classList.contains("glo-flash"));

  assert.equal(body.querySelector(".glo-meta-cards"), null);
  assert.equal(body.querySelector(".glo-meta-audit"), null);
  assert.equal(body.querySelector(".glo-meta-reading"), null);
  assert.equal(body.querySelector(".glo-meta-check"), null);
});

/** 每页正文都是同一句引文；`hold(page)` 让该页（从 1 起）的读取挂起，返回放行函数。 */
function fakePdfReader() {
  const quote = "Underlined sentence";
  const held = new Map<number, Promise<void>>();
  const pdfDocument = {
    async getPageData({ pageIndex }: { pageIndex: number }) {
      await held.get(pageIndex + 1);
      return {
        viewBox: [0, 0, 200, 300],
        chars: Array.from(quote, (c, i) => ({ c, rect: [i, 0, i + 1, 10] })),
      };
    },
  };
  const viewerWin = {
    PDFViewerApplication: { pdfDocument },
    addEventListener() {},
    removeEventListener() {},
  };
  return {
    quote,
    reader: {
      itemID: 1,
      type: "pdf",
      _internalReader: { _primaryView: { _iframeWindow: viewerWin } },
    },
    hold(page: number) {
      let release = () => {};
      held.set(
        page,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return release;
    },
  };
}

function setupOverlay() {
  const { OutlineOverlay } = loadOutlineModule("overlay", { debug() {} });
  const doc = new FakeDocument();
  const root = doc.createElement("div");
  let time = 0;
  let frame = () => {};
  const win = {
    performance: { now: () => time },
    requestAnimationFrame(cb: () => void) {
      frame = cb;
      return 1;
    },
    cancelAnimationFrame() {},
  };
  const box = { left: 10, right: 90, top: 10, bottom: 20 };
  const view = {
    geometry: () => ({ view: box }),
    resolveOverlayBoxes: (_reader: unknown, _geometry: unknown, region: { focus: unknown[] }) => ({
      box,
      focus: region.focus.map(() => box),
    }),
    viewSignature: (_reader: unknown, popupSig: string) => "page" + popupSig,
  };
  const { reader, quote, hold } = fakePdfReader();
  const overlay = new OutlineOverlay(win, doc, root, view, {
    getMode: () => "sidebar",
  });
  root.append(overlay.guideSvg);
  return {
    overlay,
    box,
    root,
    view,
    reader,
    quote,
    hold,
    tick(ms: number) {
      time = ms;
      frame();
    },
  };
}

test("划词弹窗展开和关闭时，重点句遮罩随弹窗范围同步", async () => {
  const { overlay, root, reader, quote, tick } = setupOverlay();
  const outline = { sections: [{ id: "one", children: [], anchors: [{ page: 1, quote }] }] };
  await overlay.buildMarks("key", reader, outline, () => {});
  tick(0);
  const mask = root.querySelector("mask");
  assert.ok(mask);
  const frame = { getBoundingClientRect: () => ({ left: 10, top: 5 }) };
  const update = (height: number) => {
    const popup = {
      getBoundingClientRect: () => ({
        left: 20,
        top: 10,
        right: 50,
        bottom: 10 + height,
        width: 30,
        height,
      }),
    };
    const doc = {
      querySelectorAll: (selector: string) =>
        height && selector.split(/,\s*/).includes(".selection-popup") ? [popup] : [],
    };
    overlay.updatePopups({ ...reader, _iframe: frame }, doc, "sidebar", []);
    tick(100);
  };
  update(10);
  assert.equal(mask.children[0]?.getAttribute("fill"), "white");
  assert.equal(mask.children[1]?.getAttribute("fill"), "black");
  assert.equal(mask.children[1]?.getAttribute("x"), "26");
  assert.equal(mask.children[1]?.getAttribute("y"), "11");
  update(40);
  assert.equal(mask.children[1]?.getAttribute("height"), "48");
  update(0);
  assert.equal(mask.children.length, 1);
});

test("常驻层只画重点句下划线，移除后不再绘制", async () => {
  const { overlay, root, reader, quote, tick } = setupOverlay();
  const outline = { sections: [{ id: "one", children: [], anchors: [{ page: 1, quote }] }] };
  await overlay.buildMarks("key", reader, outline, () => {});
  tick(100);
  const item = root.querySelector(".glo-mark-item");
  assert.ok(item);
  assert.deepEqual(
    item.children.map((el) => el.tagName),
    ["line"],
  );
  assert.equal(item.firstElementChild?.className, "glo-mark-line");
  assert.equal(item.firstElementChild?.getAttribute("y1"), "21.5");
  overlay.removeMarks();
  tick(200);
  assert.equal(root.querySelector(".glo-marks"), null);
});

test("仅定位到图表或段落时不绘制任何标记", () => {
  const { overlay, reader, tick } = setupOverlay();
  overlay.showGuide(reader, { focus: [] });
  tick(300);
  const guide = overlay.guideSvg as FakeElement;
  assert.equal(guide.querySelector("g")?.children.length, 0);
});

test("跳转仅在重点句下方短暂显示细线", () => {
  const { overlay, reader, box, tick } = setupOverlay();
  overlay.showGuide(reader, { focus: [box] });
  tick(300);
  const guide = overlay.guideSvg as FakeElement;
  assert.deepEqual(
    guide.querySelector("g")?.children.map((el) => el.tagName),
    ["line"],
  );
  const line = guide.querySelector(".glo-guide-mark");
  assert.ok(line);
  assert.equal(line.getAttribute("x1"), "10");
  assert.equal(line.getAttribute("x2"), "90");
  assert.equal(line.getAttribute("y1"), line.getAttribute("y2"));
  assert.ok(Number(line.getAttribute("y1")) > box.bottom);
  tick(1700);
  const opacity = Number(line.parentElement?.style.opacity);
  assert.ok(opacity > 0 && opacity < 1);
  tick(4000);
  assert.equal(guide.children.length, 0);
});

/** 带原生侧栏的阅读器文档；`selected` 决定脉络标签是否默认选中。 */
function fakeSidebar(selected: "native" | "gloss") {
  const doc = new FakeDocument();
  const el = (attrs: Record<string, string>, ...children: FakeElement[]) => {
    const node = doc.createElement("div");
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    node.append(...children);
    return node;
  };
  doc.documentElement.append(
    el(
      { id: "sidebarContainer" },
      el({ class: "sidebar-toolbar" }, el({ class: "start" })),
      el({ id: "sidebarContent" }),
    ),
  );
  return { doc, state: { sidebarOpen: selected === "native" } };
}

function setupGutter(
  status = "ready",
  sections: unknown[] = [],
  sidebar?: ReturnType<typeof fakeSidebar>,
  marksVisible = false,
) {
  const { reader, hold } = fakePdfReader();
  if (sidebar) {
    Object.assign(reader, { _iframeWindow: { document: sidebar.doc } });
    Object.assign(reader._internalReader, { _state: sidebar.state });
  }
  const prefs = new Map<string, unknown>([
    ["extensions.gloss.outlineMarksVisible", marksVisible],
    ["extensions.gloss.extraModels", "test-model"],
    ["extensions.gloss.cliAgyEnabled", true],
    ["extensions.gloss.cliAgyModels", "gemini-pro-orchestrator-neon"],
  ]);
  const { OutlineGutter } = loadOutlineModule("index", {
    Prefs: prefs,
    // 附件 3 与附件 1 是同一论文的另一个阅读器
    Reader: { _readers: [reader, { ...reader, itemID: 2 }, { ...reader, itemID: 3 }] },
    Items: { get: (id: number) => ({ libraryID: 1, key: `TEST${id === 3 ? 1 : id}` }) },
  });
  const doc = new FakeDocument();
  const win = {
    document: doc,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  };
  const emitter = <T>() => {
    let listener = (_data: T) => {};
    return {
      on(fn: (data: T) => void) {
        listener = fn;
        return () => {};
      },
      emit: (data: T) => listener(data),
    };
  };
  const paper = (attachmentID: number) => ({ source: "reader", attachmentID });
  const contextChanges = emitter<ReturnType<typeof paper>>();
  const outlineChanges = emitter<{ key: string; state: ReturnType<typeof state> }>();
  let created = 1;
  let current = status;
  const state = () => ({ status: current, outline: { created, relations: [], sections } });
  const gutter = new OutlineGutter(
    win,
    { changes: outlineChanges, state, load: async () => state() },
    { changes: contextChanges, get: () => paper(1) },
  );
  const root = doc.documentElement;
  function more() {
    const btn = root
      .querySelector(".glo-head")
      ?.querySelectorAll("button")
      .find((b) => b.getAttribute("aria-label") === "脉络操作");
    assert.ok(btn);
    btn.click();
    const menu = root.querySelector(".glo-menu");
    assert.ok(menu);
    return menu;
  }
  function toggle() {
    const btn = root.querySelector(".glo-marks-toggle");
    assert.ok(btn);
    return btn;
  }
  return {
    root,
    gutter,
    more,
    toggle,
    hold,
    openPaper: (attachmentID: number) => contextChanges.emit(paper(attachmentID)),
    setReadingMode(on: boolean) {
      Object.assign(reader._internalReader, {
        _primarySDTView: on ? { _iframe: { isConnected: true } } : null,
      });
      contextChanges.emit(paper(1));
    },
    /** 模拟脉络服务对首篇论文重新分析的状态推送。 */
    setOutline(nextStatus: string, nextCreated: number) {
      current = nextStatus;
      created = nextCreated;
      outlineChanges.emit({ key: "1/TEST1", state: state() });
    },
  };
}

test("单行顶栏仅从更多菜单切换脉络模型和思考强度，重开显示已选值", (t) => {
  const { root, gutter, more } = setupGutter();
  t.after(() => gutter.destroy());
  assert.equal(root.querySelectorAll(".glo-head").length, 1);
  assert.equal(root.querySelectorAll(".glo-modelbar").length, 0);
  assert.equal(root.querySelectorAll(".glo-model-btn").length, 0);
  const menu = more();
  assert.equal(menu.hidden, false);
  menu.querySelector(".glo-model-btn")?.click();
  const model = menu.querySelectorAll("button").find((b) => b.textContent === "test-model");
  assert.ok(model);
  model.click();
  assert.equal(menu.hidden, true);
  assert.equal(more().querySelector(".glo-model-label")?.textContent, "test-model");
  menu.querySelector(".glo-effort-btn")?.click();
  const high = menu.querySelectorAll("button").find((b) => b.textContent === "high");
  assert.ok(high);
  high.click();
  assert.equal(menu.hidden, true);
  assert.match(more().querySelector(".glo-effort-btn")?.textContent ?? "", /high/);
  assert.equal(more().hidden, true);
});

test("生成前可切换到固定思考档位模型，菜单不提供切档入口", (t) => {
  const { gutter, more } = setupGutter("idle");
  t.after(() => gutter.destroy());
  const menu = more();
  assert.doesNotMatch(menu.textContent, /导入为批注|重新分析/);
  menu.querySelector(".glo-model-btn")?.click();
  const fixed = menu
    .querySelectorAll("button")
    .find((b) => b.textContent.includes("gemini-pro-orchestrator-neon"));
  assert.ok(fixed);
  fixed.click();
  assert.match(more().querySelector(".glo-effort-fixed")?.getAttribute("title") ?? "", /档位固定/);
  assert.equal(menu.querySelector(".glo-effort-btn"), null);
});

test("分析中更多菜单禁用模型和思考强度并提示原因", (t) => {
  const { gutter, more } = setupGutter("loading");
  t.after(() => gutter.destroy());
  const menu = more();
  for (const selector of [".glo-model-btn", ".glo-effort-btn"]) {
    const btn = menu.querySelector(selector);
    assert.ok(btn);
    assert.ok(btn.getAttribute("disabled") !== null);
    assert.match(btn.getAttribute("title") ?? "", /分析中/);
  }
});

test("脉络顶栏开关控制常驻下划线且无悬浮工具条", () => {
  const { root, gutter, toggle } = setupGutter();
  try {
    assert.equal(root.querySelector(".glo-pop"), null);
    assert.match(toggle().getAttribute("title") ?? "", /已隐藏.*显示文中重点句下划线/);
    assert.equal(toggle().getAttribute("aria-pressed"), "false");
    toggle().click();
    assert.equal(toggle().getAttribute("data-on"), "true");
    assert.equal(toggle().getAttribute("aria-pressed"), "true");
    assert.match(toggle().getAttribute("title") ?? "", /隐藏文中重点句下划线/);
    assert.ok(root.querySelector(".glo-marks"));
    toggle().click();
    assert.equal(toggle().getAttribute("data-on"), "false");
    assert.equal(root.querySelector(".glo-marks"), null);
  } finally {
    gutter.destroy();
  }
});

const twoPages = [
  {
    id: "a",
    title: "摘要",
    children: [],
    anchors: [
      { page: 1, quote: "Underlined sentence" },
      { page: 2, quote: "Underlined sentence" },
    ],
  },
];

test("点击重点开关只更新按钮，顶栏与脉络树保持原节点", (t) => {
  const { root, gutter, more, toggle } = setupGutter("ready", twoPages);
  t.after(() => gutter.destroy());
  const nodes = () =>
    [".glo-head", ".glo-body", ".glo-node", ".glo-chip", ".glo-marks-toggle"].map((sel) =>
      root.querySelector(sel),
    );
  const before = nodes();
  assert.ok(before.every(Boolean));
  // 树协调会复用节点，另以节点 class 的写入次数判断整棵树是否被重新协调
  const classes = root.querySelector(".glo-node")?.classList;
  assert.ok(classes);
  const treeWrites = t.mock.method(classes, "toggle").mock;
  const menu = more();
  toggle().click();
  assert.equal(toggle().getAttribute("data-on"), "true");
  assert.equal(menu.hidden, true);
  nodes().forEach((el, i) => {
    assert.ok(el === before[i], `开启后第 ${i} 个节点被重建`);
  });
  toggle().click();
  assert.equal(toggle().getAttribute("data-on"), "false");
  nodes().forEach((el, i) => {
    assert.ok(el === before[i], `关闭后第 ${i} 个节点被重建`);
  });
  assert.equal(treeWrites.callCount(), 0);
});

/** 让页面读取与逐条定位推进到无事可做（挂起的页面除外）。 */
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

test("重点逐条定位逐条计数，定位途中重复同步不重来", async (t) => {
  const { root, gutter, more, toggle, hold } = setupGutter("ready", twoPages);
  t.after(() => gutter.destroy());
  const release = hold(2);
  toggle().click();
  assert.equal(toggle().textContent, "重点 0/2");
  const layer = root.querySelector(".glo-marks");
  assert.ok(layer);
  await settle();
  assert.equal(toggle().textContent, "重点 1/2");
  assert.match(toggle().getAttribute("title") ?? "", /未定位 0 · 待定位 1$/);
  assert.equal(layer.querySelectorAll(".glo-mark-item").length, 1);

  // 更改思考强度会广播 settings-changed，触发同一脉络的重复同步
  const menu = more();
  menu.querySelector(".glo-effort-btn")?.click();
  menu
    .querySelectorAll("button")
    .find((b) => b.textContent === "high")
    ?.click();
  assert.equal(menu.hidden, true);
  assert.ok(root.querySelector(".glo-marks") === layer);
  assert.equal(toggle().textContent, "重点 1/2");

  release();
  await settle();
  assert.equal(toggle().textContent, "重点 2/2");
  assert.doesNotMatch(toggle().getAttribute("title") ?? "", /待定位/);
  assert.equal(layer.querySelectorAll(".glo-mark-item").length, 2);
});

test("视图未变化时，后定位到的重点也会补画下划线", async () => {
  const { overlay, root, reader, tick, hold } = setupOverlay();
  const release = hold(2);
  const build = overlay.buildMarks("key", reader, { sections: twoPages }, () => {});
  const linesPerItem = () =>
    root.querySelectorAll(".glo-mark-item").map((el) => el.querySelectorAll("line").length);
  await settle();
  tick(100);
  assert.deepEqual(linesPerItem(), [1]);
  release();
  await build;
  tick(200);
  assert.deepEqual(linesPerItem(), [1, 1]);
});

test("页面数据已缓存时逐条让出事件循环，进度可被绘制", async () => {
  const { overlay, reader } = setupOverlay();
  const painted: (number | undefined)[] = [];
  await overlay.buildMarks("key", reader, { sections: twoPages }, () =>
    setTimeout(() => painted.push(overlay.marksSummary?.found), 0),
  );
  await settle();
  assert.deepEqual(painted, [1, 2]);
});

test("单条重点定位出错不影响其余重点", async () => {
  const { overlay, root, reader, view } = setupOverlay();
  Object.assign(reader._internalReader, { _primarySDTView: { _iframe: { isConnected: true } } });
  let calls = 0;
  Object.assign(view, {
    resolveSdtTarget() {
      if (calls++ === 0) throw new TypeError("can't access dead object");
      return { blockEl: null, focusRange: {} };
    },
  });
  await overlay.buildMarks("key", reader, { sections: twoPages }, () => {});
  assert.equal(root.querySelectorAll(".glo-mark-item").length, 1);
  assert.equal(overlay.marksSummary?.found, 1);
  assert.equal(overlay.marksSummary?.exact, 1);
  assert.equal(overlay.marksSummary?.pending, 0);
});

test("定位途中关闭重点立即清空图层、计数与索引提示，再开可重新定位", async (t) => {
  const { root, gutter, toggle, hold } = setupGutter("ready", twoPages);
  t.after(() => gutter.destroy());
  const chipTitles = () => root.querySelectorAll(".glo-chip").map((el) => el.getAttribute("title"));
  const plain = ["“Underlined sentence”", "“Underlined sentence”"];
  const release = hold(2);
  toggle().click();
  await settle();
  assert.match(chipTitles()[0] ?? "", /^已定位/);

  toggle().click();
  const assertOff = () => {
    assert.equal(root.querySelector(".glo-marks"), null);
    assert.equal(toggle().textContent, "重点");
    assert.deepEqual(chipTitles(), plain);
  };
  assertOff();
  release();
  await settle();
  assertOff();

  for (let i = 0; i < 3; i++) toggle().click();
  await settle();
  assert.equal(root.querySelectorAll(".glo-marks").length, 1);
  assert.equal(toggle().textContent, "重点 2/2");
  assert.ok(chipTitles().every((title) => title?.startsWith("已定位")));
});

test("重新定位、重新分析、切换视图与论文都会取消旧定位并从头开始", async (t) => {
  const quoted = { page: 1, quote: "Underlined sentence" };
  const sections = [{ id: "b", title: "引言", children: [], anchors: [quoted] }, ...twoPages];
  const { root, gutter, more, toggle, hold, openPaper, setReadingMode, setOutline } = setupGutter(
    "ready",
    sections,
  );
  t.after(() => gutter.destroy());
  const release = hold(2);
  toggle().click();
  await settle();
  const restart = async (label: string, act: () => void) => {
    const old = root.querySelector(".glo-marks");
    assert.equal(toggle().textContent, "重点 2/3", label);
    act();
    assert.equal(toggle().textContent, "重点 0/3", label);
    assert.equal(root.querySelectorAll(".glo-marks").length, 1, label);
    assert.ok(root.querySelector(".glo-marks") !== old, label);
    for (const chip of root.querySelectorAll(".glo-chip"))
      assert.equal(chip.getAttribute("title"), "“Underlined sentence”", label);
    await settle();
  };
  await restart("重新定位", () => {
    more()
      .querySelectorAll("button")
      .find((b) => b.textContent === "重新定位重点")
      ?.click();
  });
  await restart("重新分析", () => {
    setOutline("loading", 1);
    assert.equal(root.querySelector(".glo-marks"), null);
    assert.equal(root.querySelector(".glo-marks-toggle"), null);
    setOutline("ready", 2);
  });
  await restart("切换视图", () => {
    const pdfLayer = root.querySelector(".glo-marks");
    setReadingMode(true);
    assert.ok(root.querySelector(".glo-marks") !== pdfLayer);
    setReadingMode(false);
  });
  await restart("切换阅读器", () => openPaper(3));
  await restart("切换论文", () => openPaper(2));
  release();
  await settle();
  assert.equal(toggle().textContent, "重点 3/3");
  assert.equal(root.querySelectorAll(".glo-mark-item").length, 3);
});

test("重开侧栏重建脉络树后，计数与索引提示从图层补回", async (t) => {
  const sidebar = fakeSidebar("native");
  const { gutter, hold } = setupGutter("ready", twoPages, sidebar);
  t.after(() => gutter.destroy());
  const panel = sidebar.doc.documentElement;
  const toggle = () => panel.querySelector(".glo-marks-toggle");
  const chipTitles = () =>
    panel.querySelectorAll(".glo-chip").map((el) => el.getAttribute("title")?.split(" · ")[0]);
  const reopen = () => {
    const old = panel.querySelector(".glo-chip");
    gutter.toggle();
    assert.equal(panel.querySelector(".glo-chip"), null);
    gutter.toggle();
    assert.ok(panel.querySelector(".glo-chip") !== old);
  };
  gutter.toggle();
  const release = hold(2);
  toggle()?.click();
  await settle();
  reopen();
  assert.equal(toggle()?.textContent, "重点 1/2");
  assert.deepEqual(chipTitles(), ["已定位", "“Underlined sentence”"]);
  release();
  await settle();
  reopen();
  assert.equal(toggle()?.textContent, "重点 2/2");
  assert.deepEqual(chipTitles(), ["已定位", "已定位"]);
});

test("首条锚点缺少引文时，初次挂载侧栏后仍保留其定位状态", async (t) => {
  const sidebar = fakeSidebar("gloss");
  const sections = [{ id: "a", title: "摘要", children: [], anchors: [{ page: 1 }] }];
  const { gutter } = setupGutter("ready", sections, sidebar, true);
  t.after(() => gutter.destroy());
  await settle();
  const chip = sidebar.doc.documentElement.querySelector(".glo-chip");
  assert.equal(chip?.getAttribute("title"), "未定位，缺少引文或图号 · 第 1 页");
});

test("界面回写出错不影响定位、绘制与计数", async () => {
  const { overlay, root, reader } = setupOverlay();
  await overlay.buildMarks("key", reader, { sections: twoPages }, () => {
    throw new TypeError("can't access dead object");
  });
  assert.equal(root.querySelectorAll(".glo-mark-item").length, 2);
  assert.equal(overlay.marksSummary?.found, 2);
  assert.equal(overlay.marksSummary?.pending, 0);
});
