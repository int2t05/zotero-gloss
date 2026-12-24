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

function loadOutlineTreeView() {
  const { outputFiles } = buildSync({
    entryPoints: ["src/core/ui/outline/tree-view.ts"],
    bundle: true,
    format: "cjs",
    write: false,
  });
  const outFile = outputFiles[0];
  assert.ok(outFile !== undefined);
  return new Function("module", outFile.text + "\nreturn module.exports")({});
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

test("OutlineTreeView 原地渲染 sectionRef、evidenceType、surveyAudit 与 readingList", () => {
  const { OutlineTreeView } = loadOutlineTreeView();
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

  view.reconcile("pk-survey", outline, { purple: "#a28ae5", blue: "#2ea8e5" }, false);
  const body = view.body as unknown as FakeElement;
  assert.ok(doc.createdCount > 0);
  assert.equal(body.ownerDocument, doc);

  const taxRow = view.getRow("sec:taxonomy") as unknown as FakeElement;
  assert.equal(taxRow.querySelector(".glo-sec-ref")?.textContent, "IV.A");
  assert.equal(taxRow.querySelector(".glo-evidence")?.textContent, "实验事实");

  const scopeRow = view.getRow("sec:scope") as unknown as FakeElement;
  assert.equal(scopeRow.querySelector(".glo-sec-ref"), null);
  assert.equal(scopeRow.querySelector(".glo-evidence"), null);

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
  const { OutlineTreeView } = loadOutlineTreeView();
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

  view.reconcile("pk-research", outline, { purple: "#a28ae5" }, false);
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
