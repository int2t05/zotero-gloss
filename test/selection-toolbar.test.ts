import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

class ElementStub extends EventTarget {
  style = {};
  children: ElementStub[] = [];
  textContent = "";
  hidden = false;
  append(...items: ElementStub[]) {
    this.children.push(...items);
  }
  setAttribute() {}
  querySelector() {
    return this.children[0];
  }
  focus() {}
  click() {
    this.dispatchEvent(new Event("click"));
  }
  labels() {
    return this.children.map((b) => b.textContent);
  }
}

async function popup(actions?: unknown[]) {
  const { registerReaderHooks } = await bundleAndImport("src/core/ui/reader-hooks.ts");
  const prev = (globalThis as any).Zotero;
  let render!: (event: unknown) => void;
  const calls: unknown[] = [];
  (globalThis as any).Zotero = {
    Reader: {
      registerEventListener(name: string, handler: typeof render) {
        if (name === "renderTextSelectionPopup") render = handler;
      },
    },
    Prefs: {
      get: (k: string) => (k.endsWith(".quickActions") ? JSON.stringify(actions) : undefined),
    },
  };
  try {
    registerReaderHooks({
      runQuickAction: (_reader: unknown, action: unknown) => calls.push(action),
    });
    let root!: ElementStub;
    render({
      reader: {},
      doc: {
        head: new ElementStub(),
        getElementById: () => null,
        createElement: () => new ElementStub(),
      },
      params: { annotation: { text: "selected", pageLabel: "1" } },
      append: (el: ElementStub) => {
        root = el;
      },
    });
    const [bar, more] = root.children;
    assert.ok(bar && more);
    return { bar, more, calls };
  } finally {
    (globalThis as any).Zotero = prev;
  }
}

test("划词按设置顺序呈现改名操作，重复翻译模式仍各自调用对应操作", async () => {
  const actions = [
    { id: "a", mode: "agent", label: "细读", prompt: "精读{text}" },
    { id: "t1", mode: "translate", label: "直译", prompt: "" },
    { id: "t2", mode: "translate", label: "意译", prompt: "意译" },
  ];
  const { bar, more, calls } = await popup(actions);
  assert.deepEqual(bar.labels(), ["细读", "问 AI", "批注", "更多"]);
  assert.deepEqual(more.labels(), ["直译", "意译", "引用", "返回"]);
  const [custom, ask, , options] = bar.children;
  assert.ok(custom && ask && options);
  custom.click();
  ask.click();
  options.click();
  assert.equal(more.hidden, false);
  for (const button of more.children) button.click();
  assert.equal(bar.hidden, false);
  assert.equal(more.hidden, true);
  assert.deepEqual(calls, [actions[0], "ask", actions[1], actions[2], "quote"]);
});

test("空配置回退默认翻译，过滤后无有效操作仍能使用固定按钮", async () => {
  const defaults = await popup([]);
  assert.deepEqual(defaults.bar.labels(), ["翻译", "问 AI", "批注", "更多"]);
  assert.deepEqual(defaults.more.labels(), ["解释", "总结", "引用", "返回"]);
  const empty = await popup([{ id: "a", mode: "agent", label: "缺少提示词", prompt: "" }]);
  assert.deepEqual(empty.bar.labels(), ["问 AI", "批注", "更多"]);
  assert.deepEqual(empty.more.labels(), ["引用", "返回"]);
});

test("设置预览按保存规则过滤无效操作，删空后展示默认布局", async () => {
  const { ReadingSection } = await bundleAndImport(
    "src/web/settings/ReadingSection.tsx",
    new Map(),
    { jsx: true },
  );
  function preview(actions: unknown[]) {
    const groups: Record<string, string[]> = {};
    function visit(node: any, group?: string) {
      if (Array.isArray(node)) {
        for (const child of node) visit(child, group);
        return;
      }
      if (!node?.props) return;
      const row = node.props["data-group"] ?? group;
      if (row && node.type === "button") {
        groups[row] ??= [];
        groups[row].push(node.props.children);
      }
      visit(node.props.children, row);
    }
    visit(ReadingSection({ settings: {}, palette: {}, group: "划词与批注", query: "", actions }));
    return groups;
  }
  assert.deepEqual(preview([]), {
    primary: ["翻译", "问 AI", "批注", "更多"],
    more: ["解释", "总结", "引用", "返回"],
  });
  assert.deepEqual(
    preview([
      { id: "a", label: "缺提示词", mode: "agent", prompt: "" },
      { id: "b", label: "快译", mode: "translate", prompt: "" },
    ]),
    { primary: ["快译", "问 AI", "批注", "更多"], more: ["引用", "返回"] },
  );
});
