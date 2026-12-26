import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clamp, ensureStylesheet, h, HTML_NS, showNotice } from "../src/core/platform/ui/dom.ts";

interface FakeEl {
  ns: string;
  tag: string;
  attrs: Record<string, string>;
  textContent: string;
  children: Array<FakeEl | string>;
  setAttribute(k: string, v: string): void;
  append(...nodes: Array<FakeEl | string>): void;
  appendChild(node: FakeEl): FakeEl;
}

function createFakeDocument(opts: { hasHead?: boolean; existingIds?: string[] } = {}) {
  const byId = new Map<string, FakeEl>();
  for (const id of opts.existingIds ?? []) {
    byId.set(id, {
      ns: HTML_NS,
      tag: "link",
      attrs: { id },
      textContent: "",
      children: [],
      setAttribute() {},
      append() {},
      appendChild(n) {
        return n;
      },
    });
  }
  const makeEl = (ns: string, tag: string): FakeEl => {
    const el: FakeEl = {
      ns,
      tag,
      attrs: {},
      textContent: "",
      children: [],
      setAttribute(k, v) {
        el.attrs[k] = v;
        if (k === "id") byId.set(v, el);
      },
      append(...nodes) {
        el.children.push(...nodes);
      },
      appendChild(node) {
        el.children.push(node);
        return node;
      },
    };
    return el;
  };
  const head = makeEl(HTML_NS, "head");
  const documentElement = makeEl(HTML_NS, "html");
  const doc = {
    head: opts.hasHead === false ? null : head,
    documentElement,
    getElementById(id: string) {
      return byId.get(id) ?? null;
    },
    createElementNS(ns: string, tag: string) {
      return makeEl(ns, tag);
    },
  };
  return { doc: doc as unknown as Document, head, documentElement, byId };
}

describe("dom helpers", () => {
  it("h creates XHTML element, assigns textContent and attributes, and appends children", () => {
    const { doc } = createFakeDocument();
    const child = h(doc, "span", { text: "inner" });
    const div = h(doc, "div", { id: "box", class: "gl-box", text: "outer" }, [child, "tail"]);

    const raw = div as unknown as FakeEl;
    assert.equal(raw.ns, HTML_NS);
    assert.equal(raw.tag, "div");
    assert.equal(raw.attrs["id"], "box");
    assert.equal(raw.attrs["class"], "gl-box");
    assert.equal(raw.textContent, "outer");
    assert.equal(raw.attrs["text"], undefined);
    assert.equal(raw.children.length, 2);
    assert.equal((raw.children[0] as FakeEl).textContent, "inner");
    assert.equal(raw.children[1], "tail");
  });

  it("ensureStylesheet injects tokens before main sheets and deduplicates existing ids", () => {
    const { doc, head } = createFakeDocument();
    ensureStylesheet(doc);
    assert.equal(head.children.length, 2);
    const first = head.children[0] as FakeEl;
    const second = head.children[1] as FakeEl;
    assert.equal(first.attrs["id"], "gloss-tokens-css");
    assert.equal(first.attrs["href"], "chrome://gloss/content/tokens.css?v=dev");
    assert.equal(second.attrs["id"], "gloss-css");
    assert.equal(second.attrs["href"], "chrome://gloss/content/panel.css?v=dev");

    // 重复注入应跳过已存在的样式表
    ensureStylesheet(doc);
    assert.equal(head.children.length, 2);

    // 非主样式表不重复插入 tokens
    ensureStylesheet(doc, "gloss-custom-css", "chrome://gloss/content/custom.css");
    assert.equal(head.children.length, 3);
    assert.equal((head.children[2] as FakeEl).attrs["id"], "gloss-custom-css");
  });

  it("ensureStylesheet falls back to documentElement when head is missing and uses __BUILD_ID__", () => {
    const { doc, documentElement } = createFakeDocument({ hasHead: false });
    const g = globalThis as Record<string, unknown>;
    const prevBuildId = g["__BUILD_ID__"];
    g["__BUILD_ID__"] = "build-42";
    try {
      ensureStylesheet(doc, "gloss-outline-css", "chrome://gloss/content/outline.css");
    } finally {
      if (prevBuildId === undefined) delete g["__BUILD_ID__"];
      else g["__BUILD_ID__"] = prevBuildId;
    }
    assert.equal(documentElement.children.length, 2);
    assert.equal(
      (documentElement.children[0] as FakeEl).attrs["href"],
      "chrome://gloss/content/tokens.css?v=build-42",
    );
    assert.equal(
      (documentElement.children[1] as FakeEl).attrs["href"],
      "chrome://gloss/content/outline.css?v=build-42",
    );
  });

  it("clamp bounds values within [min, max]", () => {
    assert.equal(clamp(-5, 0, 10), 0);
    assert.equal(clamp(4, 0, 10), 4);
    assert.equal(clamp(25, 0, 10), 10);
  });

  it("showNotice opens a Zotero ProgressWindow with optional description and timer", () => {
    const events: string[] = [];
    const g = globalThis as Record<string, unknown>;
    const prevZotero = g["Zotero"];
    class FakeProgressWindow {
      constructor(opts: { closeOnClick?: boolean }) {
        events.push(`new:${String(opts.closeOnClick)}`);
      }
      changeHeadline(text: string) {
        events.push(`headline:${text}`);
      }
      addDescription(text: string) {
        events.push(`desc:${text}`);
      }
      show() {
        events.push("show");
      }
      startCloseTimer(ms: number) {
        events.push(`timer:${ms}`);
      }
    }
    g["Zotero"] = { ProgressWindow: FakeProgressWindow };
    try {
      showNotice("导出脉络失败", "disk full", 4000);
      assert.deepEqual(events, [
        "new:true",
        "headline:导出脉络失败",
        "desc:disk full",
        "show",
        "timer:4000",
      ]);

      events.length = 0;
      showNotice("已完成");
      assert.deepEqual(events, ["new:true", "headline:已完成", "show", "timer:1600"]);
    } finally {
      if (prevZotero === undefined) delete g["Zotero"];
      else g["Zotero"] = prevZotero;
    }
  });
});
