import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

class ElementStub extends EventTarget {
  static focused: ElementStub | undefined;
  static focusVisible: boolean | undefined;
  style = { cssText: "" };
  dataset: Record<string, string> = {};
  children: ElementStub[] = [];
  parent: ElementStub | undefined;
  attributes = new Map<string, string>();
  textContent = "";
  title = "";
  value = "";
  hidden = false;
  get childElementCount() {
    return this.children.length;
  }
  append(...items: ElementStub[]) {
    for (const item of items) item.parent = this;
    this.children.push(...items);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((el) => el !== this);
    if (this.contains(ElementStub.focused)) ElementStub.focused = undefined;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  toggleAttribute(name: string, force: boolean) {
    if (force) this.attributes.set(name, "");
    else this.attributes.delete(name);
  }
  contains(el: ElementStub | undefined): boolean {
    return el === this || this.children.some((child) => child.contains(el));
  }
  querySelector() {
    return this.children[0];
  }
  focus(how?: { focusVisible?: boolean }) {
    ElementStub.focused = this;
    ElementStub.focusVisible = how?.focusVisible;
  }
  /** detail 与浏览器一致：键盘触发为 0，鼠标单击为 1。 */
  click(detail = 0) {
    this.dispatchEvent(Object.assign(new Event("click"), { detail }));
  }
  labels() {
    return this.children.map((b) => b.textContent);
  }
  descendants(): ElementStub[] {
    return this.children.flatMap((el) => [el, ...el.descendants()]);
  }
  /** 按无障碍名称或可见文字取唯一后代。 */
  get(name: string): ElementStub {
    const [found, ...rest] = this.descendants().filter(
      (el) => (el.attributes.get("aria-label") ?? el.textContent) === name,
    );
    assert.ok(found && !rest.length, `应有唯一元素「${name}」`);
    return found;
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

interface PaperStub {
  tags?: string[];
  save?: (json: { type: string; color: string }) => Promise<void>;
}

const hostZotero: unknown = Reflect.get(globalThis, "Zotero");
afterEach(() => {
  if (hostZotero === undefined) Reflect.deleteProperty(globalThis, "Zotero");
  else Reflect.set(globalThis, "Zotero", hostZotero);
});

async function popup(actions?: unknown[], storedActions?: unknown[], paper: PaperStub = {}) {
  const { registerReaderHooks } = await bundleAndImport("src/core/selection/reader-hooks.ts");
  const cfg = await bundleAndImport("src/core/platform/config.ts");
  const prefs = new Map<string, unknown>();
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
    Items: {
      get: () => ({
        getAnnotations: () => [{ getTags: () => (paper.tags ?? []).map((tag) => ({ tag })) }],
      }),
    },
    DataObjectUtilities: { generateKey: () => "ABCD1234" },
    Annotations: {
      saveFromJSON: (_attachment: unknown, json: { type: string; color: string }) =>
        paper.save?.(json),
    },
  });
  if (storedActions) prefs.set("extensions.gloss.quickActions", JSON.stringify(storedActions));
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
      get activeElement() {
        return ElementStub.focused;
      },
      getElementById: () => null,
      createElement: () => new ElementStub(),
    },
    params: { annotation: { text: "selected", pageLabel: "1", position: { pageIndex: 0 } } },
    append: (el: ElementStub) => {
      root = el;
    },
  });
  const [bar, more] = root.children;
  assert.ok(bar && more);
  return { bar, more, calls, root, head, reopened: cfg.getSettings().quickActions };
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

test("已有标签建议的悬停提示给出完整名称，点选追加到标签框且不重复", async () => {
  const long = "Retrieval-augmented generation for knowledge-intensive tasks";
  const { root } = await popup(undefined, undefined, { tags: ["作者原文", long] });
  root.get("批注").click();
  assert.match(root.get(long).title, new RegExp(long));
  root.get(long).click();
  root.get("作者原文").click();
  root.get(long).click();
  assert.equal(root.get("标签，逗号分隔").value, `${long}, 作者原文`);
});

test("按住主键时标记按下态，松开或移出即清除；任何键按下都保留原选区", async () => {
  const { root } = await popup();
  const target = root.get("批注");
  const press = (button: number) => {
    const down = Object.assign(new Event("mousedown", { cancelable: true }), { button });
    target.dispatchEvent(down);
    assert.equal(down.defaultPrevented, true);
    return target.attributes.has("data-pressed");
  };
  for (const end of ["mouseup", "mouseleave"]) {
    assert.equal(press(0), true);
    target.dispatchEvent(new Event(end));
    assert.equal(target.attributes.has("data-pressed"), false);
  }
  assert.equal(press(2), false);
});

test("切换「更多」与「返回」后焦点跟到新行，仅键盘触发时显示焦点环", async () => {
  const { root, more } = await popup();
  for (const [detail, visible] of [
    [0, true],
    [1, false],
  ] as const) {
    root.get("更多").click(detail);
    assert.equal(ElementStub.focused, more.children[0]);
    assert.equal(ElementStub.focusVisible, visible);
    root.get("返回").click(detail);
    assert.equal(ElementStub.focused, root.get("更多"));
    assert.equal(ElementStub.focusVisible, visible);
  }
});

test("批注颜色成组命名，默认选中方法色，改选后仅新颜色处于选中态", async () => {
  const { root } = await popup();
  root.get("批注").click();
  const palette = root.get("批注颜色");
  assert.equal(palette.attributes.get("role"), "group");
  const pressed = () =>
    palette.children
      .filter((el) => el.attributes.get("aria-pressed") === "true")
      .map((el) => el.attributes.get("aria-label"));
  assert.deepEqual(pressed(), ["方法与机制"]);
  palette.get("证据与结果").click();
  assert.deepEqual(pressed(), ["证据与结果"]);
});

test("保存批注时显示进行中并忽略重复点击，失败给出原因且可改色重试", async () => {
  const outcomes: { resolve: () => void; reject: (e: Error) => void }[] = [];
  const saved: { type: string; color: string }[] = [];
  const { root } = await popup(undefined, undefined, {
    save: (json) => {
      saved.push(json);
      return new Promise((resolve, reject) => outcomes.push({ resolve, reject }));
    },
  });
  root.get("批注").click();
  const status = root.descendants().find((el) => el.attributes.get("role") === "status");
  assert.ok(status, "保存反馈应为 status 实时区域");
  const disabled = () =>
    ["高亮", "下划线"].map((name) => root.get(name).attributes.get("aria-disabled"));
  assert.equal(status.textContent, "");

  root.get("高亮").click();
  root.get("下划线").click();
  assert.equal(status.textContent, "正在保存…");
  assert.deepEqual(disabled(), ["true", "true"]);

  outcomes[0]?.reject(new Error("数据库被锁定"));
  await new Promise(setImmediate);
  assert.equal(status.textContent, "保存失败：数据库被锁定");
  assert.deepEqual(disabled(), ["false", "false"]);

  root.get("核心结论").click();
  root.get("下划线").click();
  assert.equal(status.textContent, "正在保存…");
  outcomes[1]?.resolve();
  await new Promise(setImmediate);
  assert.equal(status.textContent, "✓ 已保存");
  assert.deepEqual(
    saved.map(({ type, color }) => [type, color]),
    [
      ["highlight", "#a28ae5"],
      ["underline", "#ffd400"],
    ],
  );
});

test("保存成功后焦点从消失的保存按钮回到「批注」，已移到输入框的焦点不被抢走", async () => {
  const save = async (moveTo?: string) => {
    let done!: () => void;
    const { root } = await popup(undefined, undefined, {
      save: () => new Promise((resolve) => (done = resolve)),
    });
    root.get("批注").click();
    root.get("高亮").focus();
    root.get("高亮").click();
    if (moveTo) root.get(moveTo).focus();
    done();
    await new Promise(setImmediate);
    const { focused } = ElementStub;
    return focused && (focused.attributes.get("aria-label") ?? focused.textContent);
  };
  assert.equal(await save(), "批注");
  assert.equal(await save("评论（可选）"), "评论（可选）");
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

test("registerReaderHooks 注册的阅读器监听在 removeToolbarFromReaders 中成对解绑", async () => {
  const { registerReaderHooks, removeToolbarFromReaders } = await bundleAndImport(
    "src/core/selection/reader-hooks.ts",
    new Map(),
    { fresh: true },
  );
  const registered: Array<{ event: string; cb: unknown; pluginID: string | undefined }> = [];
  const unregistered: Array<{ event: string; cb: unknown }> = [];
  Reflect.set(globalThis, "Zotero", {
    Reader: {
      _readers: [],
      registerEventListener(event: string, cb: unknown, pluginID?: string) {
        registered.push({ event, cb, pluginID });
      },
      unregisterEventListener(event: string, cb: unknown) {
        unregistered.push({ event, cb });
      },
    },
  });
  registerReaderHooks({
    panel: null,
    pluginID: "gloss@test",
    runQuickAction() {},
    togglePanel() {},
    toggleOutline() {},
    startRegionAsk() {},
    askImageAnnotation() {},
  });
  assert.deepEqual(
    registered.map((r) => [r.event, r.pluginID]),
    [
      ["renderTextSelectionPopup", "gloss@test"],
      ["renderToolbar", "gloss@test"],
      ["createAnnotationContextMenu", "gloss@test"],
    ],
  );
  removeToolbarFromReaders();
  assert.equal(unregistered.length, 3);
  for (let i = 0; i < 3; i++) {
    assert.equal(unregistered[i]?.event, registered[i]?.event);
    assert.equal(unregistered[i]?.cb, registered[i]?.cb);
  }
  removeToolbarFromReaders();
  assert.equal(unregistered.length, 3);
});

test("registerReaderHooks 重复注册先解绑旧监听，单条解绑抛错不阻断其余监听与 DOM 清理", async () => {
  const { registerReaderHooks, removeToolbarFromReaders } = await bundleAndImport(
    "src/core/selection/reader-hooks.ts",
    new Map(),
    { fresh: true },
  );
  const registered: Array<{ event: string; cb: unknown }> = [];
  const unregistered: Array<{ event: string; cb: unknown }> = [];
  const logged: unknown[] = [];
  const removedIds: string[] = [];
  const removedNodes: string[] = [];
  const styleNode = { remove: () => removedIds.push("gloss-selpopup-css") };
  const popupNode = { remove: () => removedNodes.push("gl-sel-wrap") };
  const sectionNode = {
    classList: { contains: (cls: string) => cls === "section" },
    childElementCount: 0,
    remove: () => removedNodes.push("section"),
  };
  const toolbarNode = {
    parentElement: sectionNode,
    remove: () => removedNodes.push("gloss-toolbar"),
  };
  const doc = {
    getElementById: (id: string) => (id === "gloss-selpopup-css" ? styleNode : null),
    querySelectorAll: (sel: string) => {
      if (sel === ".gl-sel-wrap") return [popupNode];
      if (sel === ".gloss-toolbar") return [toolbarNode];
      return [];
    },
  };
  let failFirst = false;
  Reflect.set(globalThis, "Zotero", {
    logError(err: unknown) {
      logged.push(err);
    },
    Reader: {
      _readers: [{ _iframeWindow: { document: doc } }],
      registerEventListener(event: string, cb: unknown) {
        registered.push({ event, cb });
      },
      unregisterEventListener(event: string, cb: unknown) {
        unregistered.push({ event, cb });
        if (failFirst) {
          failFirst = false;
          throw new Error("unregister boom");
        }
      },
    },
  });
  const host = {
    panel: null,
    pluginID: "gloss@test",
    runQuickAction() {},
    togglePanel() {},
    toggleOutline() {},
    startRegionAsk() {},
    askImageAnnotation() {},
  };
  registerReaderHooks(host);
  registerReaderHooks(host);
  assert.equal(registered.length, 6);
  assert.deepEqual(unregistered, registered.slice(0, 3));

  unregistered.length = 0;
  failFirst = true;
  removeToolbarFromReaders();
  assert.deepEqual(unregistered, registered.slice(3, 6));
  assert.equal(logged.length, 1);
  assert.match(String(logged[0]), /unregister boom/);
  assert.deepEqual(removedIds, ["gloss-selpopup-css"]);
  assert.deepEqual(removedNodes, ["gl-sel-wrap", "gloss-toolbar", "section"]);
});
