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
    entryPoints: [`src/core/ui/outline/${name}.ts`],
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

test("OutlineTreeView 原地渲染 sectionRef、evidenceType、surveyAudit 与 readingList", () => {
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
      {
        citation: "Smith et al., 2022",
        reason: "补充基准对比",
        priority: "medium",
      },
    ],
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

  const auditCard = body.querySelector(".glo-meta-audit");
  assert.ok(auditCard);
  assert.equal(auditCard.ownerDocument, doc);
  assert.match(auditCard.textContent, /系统综述/);
  assert.match(auditCard.textContent, /2018-2025 IEEE\/ACM/);
  assert.match(auditCard.textContent, /少量自引需关注/);

  // 默认折叠，点击头部按钮展开
  assert.equal(auditCard.classList.contains("glo-meta-open"), false);
  const auditToggle = auditCard.querySelector(".glo-meta-head");
  assert.ok(auditToggle);
  auditToggle.click();
  assert.equal(auditCard.classList.contains("glo-meta-open"), true);

  const listCard = body.querySelector(".glo-meta-reading");
  assert.ok(listCard);
  assert.match(listCard.textContent, /Vaswani et al\., 2017/);
  assert.match(listCard.textContent, /奠基性架构/);
  assert.match(listCard.textContent, /高/);
  assert.match(listCard.textContent, /中/);
});

test("OutlineTreeView 原地渲染 research readingCheck（fiveC 与 sixQuestions）", () => {
  const { OutlineTreeView } = loadOutlineModule("tree-view");
  const doc = new FakeDocument();
  const view = new OutlineTreeView(doc as unknown as Document, makeCallbacks());
  const outline = {
    version: 1,
    kind: "research",
    oneLine: "研究测试",
    model: "test",
    created: 0,
    relations: [],
    sections: [
      {
        id: "sec:method",
        key: "method",
        title: "本文方法",
        summary: "核心算法",
        sectionRef: "3.2",
        evidenceType: "作者原文",
        anchors: [],
        children: [],
      },
    ],
    readingCheck: {
      fiveC: {
        category: "控制论文",
        contributions: "提出新框架",
      },
      sixQuestions: ["核心假设是否成立？", "消融是否充分？"],
    },
  };

  view.reconcile("pk-research", outline, false);
  const body = view.body as unknown as FakeElement;
  const checkCard = body.querySelector(".glo-meta-check");
  assert.ok(checkCard);
  assert.equal(checkCard.ownerDocument, doc);
  assert.match(checkCard.textContent, /分类/);
  assert.match(checkCard.textContent, /贡献/);
  assert.match(checkCard.textContent, /控制论文/);
  assert.match(checkCard.textContent, /提出新框架/);
  assert.match(checkCard.textContent, /核心假设是否成立/);
  assert.match(checkCard.textContent, /消融是否充分/);
  assert.equal(body.querySelector(".glo-meta-audit"), null);
  assert.equal(body.querySelector(".glo-meta-reading"), null);
});

function setupOverlay() {
  const { OutlineOverlay } = loadOutlineModule("overlay");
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
    viewSignature: () => "page",
  };
  const quote = "Underlined sentence";
  const pdfDocument = {
    getPageData: async () => ({
      viewBox: [0, 0, 200, 300],
      chars: Array.from(quote, (c, i) => ({ c, rect: [i, 0, i + 1, 10] })),
    }),
  };
  const reader = {
    _internalReader: { _primaryView: { _iframeWindow: { PDFViewerApplication: { pdfDocument } } } },
  };
  const overlay = new OutlineOverlay(win, doc, root, view, {
    getCurrentReader: () => reader,
    getMode: () => "sidebar",
  });
  root.append(overlay.guideSvg);
  return {
    overlay,
    box,
    root,
    reader,
    quote,
    tick(ms: number) {
      time = ms;
      frame();
    },
  };
}

test("常驻层只画重点句下划线，移除后不再绘制", async () => {
  const { overlay, root, reader, quote, tick } = setupOverlay();
  const outline = { sections: [{ id: "one", children: [], anchors: [{ page: 1, quote }] }] };
  await overlay.buildMarks(
    "key",
    reader,
    outline,
    () => undefined,
    () => {},
  );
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

function setupGutter(status = "ready") {
  const prefs = new Map<string, unknown>([
    ["extensions.gloss.extraModels", "test-model"],
    ["extensions.gloss.cliAgyEnabled", true],
    ["extensions.gloss.cliAgyModels", "gemini-pro-orchestrator-neon"],
  ]);
  const { OutlineGutter } = loadOutlineModule("index", {
    Prefs: prefs,
    Reader: { _readers: [{ itemID: 1, type: "pdf" }] },
    Items: { get: () => ({ libraryID: 1, key: "TEST" }) },
  });
  const doc = new FakeDocument();
  const win = {
    document: doc,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  };
  const changes = { on: () => () => {} };
  const state = () => ({ status, outline: { created: 1, sections: [] } });
  const gutter = new OutlineGutter(
    win,
    { changes, state, load: async () => state() },
    { changes, get: () => ({ source: "reader", attachmentID: 1 }) },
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
  return { root, gutter, more };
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
  const high = menu.querySelectorAll("button").find((b) => b.textContent === "高");
  assert.ok(high);
  high.click();
  assert.equal(menu.hidden, true);
  assert.match(more().querySelector(".glo-effort-btn")?.textContent ?? "", /高/);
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
  const { root, gutter } = setupGutter();
  try {
    const toggle = () => {
      const btn = root.querySelector(".glo-marks-toggle");
      assert.ok(btn);
      return btn;
    };
    assert.equal(root.querySelector(".glo-pop"), null);
    assert.match(toggle().getAttribute("title") ?? "", /显示文中重点句下划线/);
    toggle().click();
    assert.equal(toggle().getAttribute("data-on"), "true");
    assert.match(toggle().getAttribute("title") ?? "", /隐藏文中重点句下划线/);
    assert.ok(root.querySelector(".glo-marks"));
    toggle().click();
    assert.equal(toggle().getAttribute("data-on"), "false");
    assert.equal(root.querySelector(".glo-marks"), null);
  } finally {
    gutter.destroy();
  }
});
