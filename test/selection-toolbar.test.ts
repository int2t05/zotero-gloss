import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

class ElementStub extends EventTarget {
  style = { cssText: "" };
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

interface VNodeLike {
  type?: unknown;
  props?: {
    children?: unknown;
    onClick?: () => void;
    "data-group"?: string;
  };
}

async function popup(actions?: unknown[], storedActions?: unknown[]) {
  const { registerReaderHooks } = await bundleAndImport("src/core/selection/reader-hooks.ts");
  const cfg = await bundleAndImport("src/core/platform/config.ts");
  const prefs = new Map<string, unknown>();
  const hadPrev = Object.hasOwn(globalThis, "Zotero");
  const prev: unknown = Reflect.get(globalThis, "Zotero");
  let render!: (event: unknown) => void;
  const calls: unknown[] = [];
  Reflect.set(globalThis, "Zotero", {
    Reader: {
      registerEventListener(name: string, handler: typeof render) {
        if (name === "renderTextSelectionPopup") render = handler;
      },
    },
    Prefs: {
      get: (k: string) => prefs.get(k),
      set: (k: string, v: unknown) => prefs.set(k, v),
    },
  });
  if (storedActions) prefs.set("extensions.gloss.quickActions", JSON.stringify(storedActions));
  try {
    if (actions) cfg.saveSettings({ quickActions: actions });
    registerReaderHooks({
      runQuickAction: (_reader: unknown, action: unknown) => calls.push(action),
    });
    let root!: ElementStub;
    const head = new ElementStub();
    render({
      reader: {},
      doc: {
        head,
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
    return { bar, more, calls, root, head, reopened: cfg.getSettings().quickActions };
  } finally {
    if (hadPrev) Reflect.set(globalThis, "Zotero", prev);
    else Reflect.deleteProperty(globalThis, "Zotero");
  }
}

test("无侧栏的阅读器仅加载划词样式，浮条自带按钮尺寸与悬停色", async () => {
  const { head, root } = await popup();
  assert.equal(head.children.length, 1);
  const [style] = head.children;
  assert.ok(style);
  assert.doesNotMatch(style.textContent, /@import/);
  assert.match(root.style.cssText, /--gl-toolbar-size:\s*28px/);
  assert.match(root.style.cssText, /--gl-toolbar-hover:\s*var\(/);
});

test("划词按设置顺序呈现改名操作，重复翻译模式仍各自调用对应操作", async () => {
  const actions = [
    { id: "a", mode: "agent", label: "细读", prompt: "  精读{text}  " },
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

test("随其他设置落盘的旧默认列表仍以「翻译」为首，用户主动排成同样顺序时照用", async () => {
  // v0.5.0 落盘的默认列表原文。
  const explain = {
    id: "explain",
    label: "解释",
    mode: "agent",
    prompt:
      "请结合论文上下文解释下面这段内容（必要时查阅论文其他部分），说明其含义、作用以及涉及的关键概念：\n\n{text}",
  };
  const translate = { id: "translate", label: "翻译", mode: "translate", prompt: "" };
  const summarize = {
    id: "summarize",
    label: "总结",
    mode: "agent",
    prompt: "请用简洁的要点总结下面这段内容的核心意思：\n\n{text}",
  };
  const explainFirst = [explain, translate, summarize];
  const stale = await popup(undefined, explainFirst);
  assert.deepEqual(stale.bar.labels(), ["翻译", "问 AI", "批注", "更多"]);
  assert.deepEqual(stale.more.labels(), ["解释", "总结", "引用", "返回"]);

  const chosen = await popup(explainFirst);
  assert.deepEqual(chosen.bar.labels(), ["解释", "问 AI", "批注", "更多"]);
  const customised = await popup(undefined, [{ ...explain, label: "讲解" }, translate, summarize]);
  assert.deepEqual(customised.bar.labels(), ["讲解", "问 AI", "批注", "更多"]);
});

test("设置预览与保存重开后的划词浮条一致，过滤为空时只展示固定操作", async () => {
  const { SelectionSection } = await bundleAndImport(
    "src/web/settings/SelectionSection.tsx",
    new Map(),
    { jsx: true },
  );
  let removeLast!: () => void;
  let resetGroup = "";
  function preview(actions: unknown[]) {
    const groups: Record<string, string[]> = {};
    function visit(node: unknown, group?: string) {
      if (Array.isArray(node)) {
        for (const child of node) visit(child, group);
        return;
      }
      if (typeof node !== "object" || node === null) return;
      const vnode = node as VNodeLike;
      if (!vnode.props) return;
      if (vnode.type === "button" && vnode.props.children === "恢复默认" && vnode.props.onClick)
        removeLast = vnode.props.onClick;
      const row = vnode.props["data-group"] ?? group;
      if (row && vnode.type === "button") {
        assert.ok(typeof vnode.props.children === "string");
        groups[row] ??= [];
        groups[row].push(vnode.props.children);
      }
      visit(vnode.props.children, row);
    }
    visit(
      SelectionSection({
        group: "annotation",
        query: "",
        actions,
        set: () => {},
        setAction: () => {},
        reset: (group: string) => {
          resetGroup = group;
        },
      }),
    );
    return groups;
  }
  const invalid = await popup([{ id: "agent", label: "解释", mode: "agent", prompt: "" }]);
  assert.deepEqual(preview(invalid.reopened), {
    primary: ["问 AI", "批注", "更多"],
    more: ["引用", "返回"],
  });
  preview([{ id: "a", label: "快译", mode: "translate", prompt: "" }]);
  removeLast();
  assert.equal(resetGroup, "actions");
  const defaults = await popup([]);
  assert.deepEqual(preview(defaults.reopened), {
    primary: ["翻译", "问 AI", "批注", "更多"],
    more: ["解释", "总结", "引用", "返回"],
  });
  assert.deepEqual(
    preview([
      { id: "a", label: "缺提示词", mode: "agent", prompt: "" },
      { id: "space", label: "空白", mode: "agent", prompt: "   " },
      { id: "blank", label: "  ", mode: "translate", prompt: "" },
      { id: "b", label: "快译", mode: "translate", prompt: "" },
    ]),
    { primary: ["快译", "问 AI", "批注", "更多"], more: ["引用", "返回"] },
  );
});
