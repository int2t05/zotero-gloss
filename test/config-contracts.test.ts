import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { Emitter, type GlobalEvent } from "../src/core/platform/events.ts";
import { AI_ASSIST_TAG } from "../src/shared/reading-colors.ts";
import { selectionToolbar } from "../src/shared/selection-toolbar.ts";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

const bundleConfigModule = (entry: string, stubs: Map<string, string>) =>
  bundleAndImport(entry, stubs, { jsx: true, fresh: true });

interface FakeVNode {
  type?: ((props: Record<string, unknown>) => unknown) | string | symbol;
  props?: Record<string, unknown>;
}

interface ReadingProps {
  settings: Record<string, unknown>;
  set: (key: string, value: unknown) => void;
}

function setTempGlobal(key: string, value: unknown): () => void {
  const hadOwn = Object.hasOwn(globalThis, key);
  const prev: unknown = Reflect.get(globalThis, key);
  Reflect.set(globalThis, key, value);
  return () => {
    if (hadOwn) Reflect.set(globalThis, key, prev);
    else Reflect.deleteProperty(globalThis, key);
  };
}

/** 构造最小内存 Zotero.Prefs 替身。 */
function withFakePrefs(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  const restoreZotero = setTempGlobal("Zotero", {
    Prefs: {
      get: (key: string) => store.get(key),
      set: (key: string, value: unknown) => {
        store.set(key, value);
      },
    },
  });
  return {
    store,
    restore: restoreZotero,
  };
}

describe("config.ts 默认值与无效值回退契约", () => {
  it("缺失、越界或畸形配置值回退默认值，且 maxReadChars 被钳制在合法区间", async () => {
    const fake = withFakePrefs({
      "extensions.gloss.apiKey": null,
      "extensions.gloss.maxReadChars": "not-a-number",
      "extensions.gloss.quickActions": "{bad json",
    });
    try {
      const cfg = await bundleConfigModule("src/core/platform/config.ts", new Map());
      let s = cfg.getSettings();
      assert.equal(s.minerEnabled, false);
      assert.equal(s.minerAuto, false);
      assert.equal(s.apiKey, "");
      assert.equal(s.writeTools, "");
      assert.equal(s.turbo, false);
      cfg.saveSettings({ writeTools: "memory_write,edit", turbo: true });
      const saved = await bundleConfigModule("src/core/platform/config.ts", new Map());
      assert.equal(saved.getSettings().writeTools, "memory_write,edit");
      assert.equal(saved.getSettings().turbo, true);
      assert.equal(s.localToolsEnabled, false);
      assert.equal(s.localToolRoots, "");
      assert.equal(s.baseUrl, "https://api.deepseek.com");
      assert.equal(s.maxReadChars, 8000);
      assert.deepEqual(s.quickActions, cfg.DEFAULT_QUICK_ACTIONS);

      fake.store.set("extensions.gloss.maxReadChars", 10);
      assert.equal(cfg.getSettings().maxReadChars, 1000);

      fake.store.set("extensions.gloss.maxReadChars", 999999);
      assert.equal(cfg.getSettings().maxReadChars, 50000);

      // 空数组回退默认动作；缺名称或提示词的条目原样保留，供设置页继续编辑
      fake.store.set("extensions.gloss.quickActions", JSON.stringify([]));
      assert.deepEqual(cfg.getSettings().quickActions, cfg.DEFAULT_QUICK_ACTIONS);

      fake.store.set(
        "extensions.gloss.quickActions",
        JSON.stringify([
          { label: "", mode: "agent", prompt: "x" },
          { label: "缺少提示词", mode: "agent", prompt: "" },
        ]),
      );
      assert.deepEqual(
        cfg.getSettings().quickActions.map((a: { label: string }) => a.label),
        ["", "缺少提示词"],
      );

      fake.store.set(
        "extensions.gloss.quickActions",
        JSON.stringify([null, "x", 1, { label: "快译", mode: "translate" }]),
      );
      assert.deepEqual(
        cfg.getSettings().quickActions.map((a: { label: string }) => a.label),
        ["快译"],
      );

      // 合法条目被规范化，translate 模式允许空 prompt
      fake.store.set(
        "extensions.gloss.quickActions",
        JSON.stringify([{ label: "快译", mode: "translate" }]),
      );
      s = cfg.getSettings();
      assert.equal(s.quickActions.length, 1);
      assert.equal(s.quickActions[0].id, "custom0");
      assert.equal(s.quickActions[0].label, "快译");
      assert.equal(s.quickActions[0].mode, "translate");
      assert.equal(s.quickActions[0].prompt, "");
    } finally {
      fake.restore();
    }
  });

  it("saveSettings 忽略未知键并序列化 quickActions；readingDefaults 不含凭证与模型分配", async () => {
    const fake = withFakePrefs();
    try {
      const cfg = await bundleConfigModule("src/core/platform/config.ts", new Map());
      cfg.saveSettings({
        outlineWidth: 360,
        quickActions: [{ id: "q1", label: "总结", mode: "agent", prompt: "{text}" }],
        unknownSecret: "should-not-be-written",
      } as Record<string, unknown>);

      assert.equal(fake.store.get("extensions.gloss.outlineWidth"), 360);
      assert.equal(fake.store.has("extensions.gloss.unknownSecret"), false);
      assert.equal(
        fake.store.get("extensions.gloss.quickActions"),
        JSON.stringify([{ id: "q1", label: "总结", mode: "agent", prompt: "{text}" }]),
      );

      const defaults = cfg.readingDefaults();
      const allKeys = Object.values(defaults).flatMap((g) => Object.keys(g as object));
      for (const forbidden of [
        "apiKey",
        "tavilyKey",
        "braveKey",
        "model",
        "quickModel",
        "outlineModel",
      ]) {
        assert.equal(allKeys.includes(forbidden), false);
      }
    } finally {
      fake.restore();
    }
  });

  const readPrefsFile = () =>
    readFileSync(path.resolve(import.meta.dirname, "../addon/prefs.js"), "utf8");

  it("addon/prefs.js 中 annotationTag 默认值与 AI_ASSIST_TAG 保持一致", () => {
    const prefsText = readPrefsFile();
    const match = prefsText.match(/pref\("extensions\.gloss\.annotationTag",\s*"([^"]*)"\);/);
    assert.ok(match, "未在 addon/prefs.js 中找到 extensions.gloss.annotationTag");
    assert.equal(match[1], AI_ASSIST_TAG);
  });

  it("config.ts#DEFAULTS 的每个键都在 addon/prefs.js 中存在默认声明且默认值一致", async () => {
    const fake = withFakePrefs();
    try {
      const cfg = await bundleConfigModule("src/core/platform/config.ts", new Map());
      const declared = new Map<string, unknown>();
      for (const line of readPrefsFile().split(/\r?\n/)) {
        const match = line.match(/^\s*pref\("extensions\.gloss\.([^"]+)",\s*(.+)\);$/);
        if (match?.[1] && match[2] !== undefined) declared.set(match[1], JSON.parse(match[2]));
      }
      assert.ok(declared.has("quickActions"), "addon/prefs.js 缺失 quickActions 声明");
      const draft = cfg.getSettings("draft") as Record<string, unknown>;
      const defaultKeys = Object.keys(draft).filter((k) => k !== "quickActions");
      const missing = defaultKeys.filter((k) => !declared.has(k));
      assert.deepEqual(missing, [], `addon/prefs.js 缺失以下默认声明: ${missing.join(", ")}`);
      for (const key of defaultKeys) {
        assert.strictEqual(declared.get(key), draft[key], `addon/prefs.js 中 ${key} 默认值不一致`);
      }
    } finally {
      fake.restore();
    }
  });
});

let harnessSeq = 0;

/** 构造用于驱动 Settings 组件自动保存契约的最小 Preact + DOM/window 替身，可同时挂载多个页面。 */
function createSettingsAppHarness(initial: Record<string, unknown>) {
  const harnessKey = `__glossSettingsHarness${++harnessSeq}`;
  const saved: Array<Record<string, unknown>> = [];
  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  let statusUpdates = 0;

  const states: unknown[] = [];
  const refs: Array<{ current: unknown }> = [];
  const effects: Array<{
    deps: unknown[] | undefined;
    cleanup?: (() => void) | undefined;
    fn: (() => (() => void) | undefined) | null;
  }> = [];
  let stateCursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  let rootComponent: ((props: Record<string, unknown>) => unknown) | null = null;
  let lastReadingProps: ReadingProps | null = null;
  let elements: FakeVNode[] = [];
  let disposed = false;

  const depsEqual = (a?: unknown[], b?: unknown[]) =>
    !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

  /** 递归展开最小 vnode 树，使函数子组件（如 ChatSection）得以收到 props。 */
  function walkVNode(node: unknown): void {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walkVNode(item);
      return;
    }
    const vnode = node as FakeVNode;
    if (typeof vnode.type === "function") {
      walkVNode(vnode.type(vnode.props ?? {}));
      return;
    }
    elements.push(vnode);
    walkVNode(vnode.props?.["children"]);
  }

  function renderTree() {
    if (disposed || !rootComponent) return;
    stateCursor = 0;
    refCursor = 0;
    effectCursor = 0;
    elements = [];
    const vnode = rootComponent({});
    walkVNode(vnode);
    // 依次运行本轮待执行的 effect（简化同步调度）
    for (const eff of effects) {
      if (eff.fn) {
        const fn = eff.fn;
        eff.fn = null;
        if (typeof eff.cleanup === "function") eff.cleanup();
        eff.cleanup = fn();
      }
    }
  }

  const harness = {
    saved,
    getElements: () => elements,
    getStatusUpdates: () => statusUpdates,
    getReadingProps: () => lastReadingProps,
    setReadingProps: (p: ReadingProps) => {
      lastReadingProps = p;
    },
    triggerWindowEvent: (type: string) => {
      for (const fn of [...(windowListeners.get(type) ?? [])]) fn();
    },
    unmount: () => {
      disposed = true;
      for (const eff of effects) {
        if (typeof eff.cleanup === "function") eff.cleanup();
        eff.cleanup = undefined;
      }
    },
    render: (vnode: FakeVNode) => {
      rootComponent = typeof vnode.type === "function" ? vnode.type : null;
      renderTree();
    },
    useState: (init: unknown) => {
      const idx = stateCursor++;
      if (idx >= states.length) {
        states.push(typeof init === "function" ? (init as () => unknown)() : init);
      }
      const setState = (val: unknown) => {
        if (idx === 2) statusUpdates++;
        const next =
          typeof val === "function" ? (val as (prev: unknown) => unknown)(states[idx]) : val;
        if (!Object.is(states[idx], next)) {
          states[idx] = next;
          renderTree();
        }
      };
      return [states[idx], setState];
    },
    useRef: (init: unknown) => {
      const idx = refCursor++;
      if (idx >= refs.length) refs.push({ current: init });
      return refs[idx];
    },
    useMemo: <T>(fn: () => T) => fn(),
    useEffect: (fn: () => (() => void) | undefined, deps?: unknown[]) => {
      const idx = effectCursor++;
      const prev = effects[idx];
      if (!prev || !deps || !depsEqual(prev.deps, deps)) {
        effects[idx] = { deps, cleanup: prev?.cleanup, fn };
      }
    },
    api: {
      events: new Emitter<GlobalEvent>(),
      getSettings: () => initial,
      getWebMcpDraft: () => ({ enabled: false, url: "", headerName: "", headerValue: "" }),
      saveSettings: (next: Record<string, unknown>) => {
        saved.push(next);
      },
      readingDefaults: () => ({ outline: { outlineWidth: 300, outlineVisible: true } }),
      listModels: () => [
        {
          id: "deepseek-flash",
          name: "Flash",
          provider: "deepseek",
          thinkingLevels: ["low", "high"],
        },
      ],
      cli: {
        detect: async () => ({ ok: false }),
        agyStatus: async () => ({ installed: false }),
        refreshAgyModels: async () => [],
      },
      fetchRemoteModels: async () => [],
    },
  };

  const restoreHarness = setTempGlobal(harnessKey, harness);
  const restoreWindow = setTempGlobal("window", {
    matchMedia: () => ({
      matches: false,
      media: "(prefers-color-scheme: dark)",
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
  });
  const restoreDocument = setTempGlobal("document", {
    getElementById: () => ({}),
    querySelectorAll: () => [],
    querySelector: () => null,
    documentElement: { toggleAttribute() {} },
  });

  const stubs = new Map<string, string>([
    [
      "preact",
      `export const render = (v) => globalThis.${harnessKey}.render(v); export const h = (type, props, ...children) => ({ type, props: { ...props, children } });`,
    ],
    [
      "preact/jsx-runtime",
      `export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx; export const Fragment = Symbol("Fragment");`,
    ],
    [
      "preact/hooks",
      `
      const h = () => globalThis.${harnessKey};
      export const useState = (i) => h().useState(i);
      export const useRef = (i) => h().useRef(i);
      export const useMemo = (f, d) => h().useMemo(f, d);
      export const useEffect = (f, d) => h().useEffect(f, d);
    `,
    ],
    [
      "./api",
      `export const clone = (x) => JSON.parse(JSON.stringify(x)); export const getApi = () => globalThis.${harnessKey}.api; export const subscribe = (emitter, fn) => emitter.on(fn);`,
    ],
    ["./ui", `export const Dropdown = () => null; export const Collapsible = () => null;`],
    [
      "./settings/controls",
      `
      export const Field = (props) => props.children;
      export const Toggle = () => null;
      export const errText = (e) => String(e);
      export const modelOptions = () => [];
      export const parseJsonList = () => [];
      export const splitIds = () => [];
    `,
    ],
    ["./settings/ModelsSection", "export const ModelsSection = () => null;"],
    [
      "./settings/ChatSection",
      `export const ChatSection = (props) => { globalThis.${harnessKey}.setReadingProps(props); return null; };`,
    ],
    ["./settings/OutlineSection", "export const OutlineSection = () => null;"],
    ["./settings/AnnotationSection", "export const AnnotationSection = () => null;"],
    ["./settings/SelectionSection", "export const SelectionSection = () => null;"],
    ["./settings/MinerSection", "export const MinerSection = () => null;"],
    ["./settings/WebMcpSection", "export const WebMcpSection = () => null;"],
    ["./settings/WebSearchSection", "export const WebSearchSection = () => null;"],
    ["./settings/LocalToolsSection", "export const LocalToolsSection = () => null;"],
    ["./settings/WorkspaceSection", "export const WorkspaceSection = () => null;"],
  ]);

  const restore = () => {
    restoreHarness();
    restoreWindow();
    restoreDocument();
  };

  return { harness, stubs, restore };
}

describe("Settings 自动保存契约", () => {
  it("初始化不误触发保存；300ms 防抖合并多次修改为一次落盘", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const ctx = createSettingsAppHarness({
      model: "deepseek-flash",
      outlineWidth: 300,
      readingColors: "",
      quickActions: [{ id: "a", label: "快译", mode: "translate", prompt: "" }],
      apiKey: "",
    });
    try {
      await bundleConfigModule("src/web/settings.tsx", ctx.stubs);
      assert.equal(ctx.harness.saved.length, 0);

      // 连续修改两次，每次间隔不足 300ms
      const readingProps = ctx.harness.getReadingProps();
      assert.ok(readingProps);
      readingProps.set("outlineWidth", 320);
      mock.timers.tick(200);
      assert.equal(ctx.harness.saved.length, 0);

      readingProps.set("outlineWidth", 360);
      mock.timers.tick(250);
      assert.equal(ctx.harness.saved.length, 0);

      mock.timers.tick(50);
      assert.equal(ctx.harness.saved.length, 1);
      assert.equal(ctx.harness.saved[0]?.["outlineWidth"], 360);
      assert.ok(
        ctx.harness.saved[0] !== undefined && !("quickActions" in ctx.harness.saved[0]),
        "保存无关设置不应写回未改动的划词操作",
      );
    } finally {
      ctx.harness.unmount();
      ctx.restore();
      mock.timers.reset();
    }
  });

  it("pagehide 立即冲刷未落盘修改；卸载时静默落盘且无变更不重复写入", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const ctx = createSettingsAppHarness({
      model: "deepseek-flash",
      outlineWidth: 300,
      readingColors: "",
      quickActions: [{ id: "a", label: "快译", mode: "translate", prompt: "" }],
      apiKey: "",
    });
    try {
      await bundleConfigModule("src/web/settings.tsx", ctx.stubs);
      const readingProps = ctx.harness.getReadingProps();
      assert.ok(readingProps);

      // 1) 未满 300ms 触发 pagehide，立即冲刷一次
      readingProps.set("outlineWidth", 340);
      assert.equal(ctx.harness.saved.length, 0);
      ctx.harness.triggerWindowEvent("pagehide");
      assert.equal(ctx.harness.saved.length, 1);
      assert.equal(ctx.harness.saved[0]?.["outlineWidth"], 340);

      // 已落盘后到定时器周期不再重复保存
      mock.timers.tick(500);
      assert.equal(ctx.harness.saved.length, 1);

      // 2) 再次修改后立即卸载，静默落盘且不增加 status 更新
      readingProps.set("outlineWidth", 380);
      const statusBeforeUnmount = ctx.harness.getStatusUpdates();
      ctx.harness.unmount();
      assert.equal(ctx.harness.saved.length, 2);
      assert.equal(ctx.harness.saved[1]?.["outlineWidth"], 380);
      assert.equal(ctx.harness.getStatusUpdates(), statusBeforeUnmount);

      // 3) 再次调用卸载清理不会重复写入
      ctx.harness.unmount();
      assert.equal(ctx.harness.saved.length, 2);
    } finally {
      ctx.restore();
      mock.timers.reset();
    }
  });
});

/** 以真实 config.ts 与划词操作区块打开设置页，驱动界面并读取预览与浮条顺序；共用 events 的页面互为另一窗口。 */
async function openSelectionSettings(events = new Emitter<GlobalEvent>()) {
  const cfg = await bundleConfigModule("src/core/platform/config.ts", new Map());
  const ctx = createSettingsAppHarness({});
  const { harness, stubs } = ctx;
  Object.assign(harness.api, {
    events,
    getSettings: cfg.getSettings,
    saveSettings: (patch: Record<string, unknown>) => {
      cfg.saveSettings(patch);
      events.emit({ type: "settings-changed" });
    },
    readingDefaults: cfg.readingDefaults,
  });
  stubs.delete("./settings/SelectionSection");
  stubs.set("../ui", "export const Dropdown = () => null;");
  await bundleConfigModule("src/web/settings.tsx", stubs);

  const all = (type: string, key: string, value: unknown) =>
    harness.getElements().filter((el) => el.type === type && el.props?.[key] === value);
  const fire = (el: FakeVNode | undefined, handler: string, event?: unknown) => {
    const fn = el?.props?.[handler];
    assert.ok(typeof fn === "function", `未找到可触发 ${handler} 的控件`);
    fn(event);
  };
  const withoutFixed = (labels: string[]) =>
    labels.filter((label) => !["问 AI", "批注", "更多", "引用", "返回"].includes(label));
  return {
    cfg,
    api: harness.api,
    get: (key: string) => harness.getReadingProps()?.settings[key],
    focus: () => harness.triggerWindowEvent("focus"),
    toggleTurbo: (checked: boolean) =>
      fire(all("input", "type", "checkbox")[0], "onChange", { currentTarget: { checked } }),
    turbo: () => all("input", "type", "checkbox")[0]?.props?.["checked"],
    set: (key: string, value: unknown) => harness.getReadingProps()?.set(key, value),
    click: (text: string, index = 0) => fire(all("button", "children", text)[index], "onClick"),
    rename: (index: number, value: string) =>
      fire(all("input", "class", "a-label")[index], "onInput", { target: { value } }),
    editPrompt: (index: number, value: string) =>
      fire(all("textarea", "rows", 2)[index], "onInput", { target: { value } }),
    rows: () => all("input", "class", "a-label").map((el) => el.props?.["value"]),
    preview: () =>
      withoutFixed(
        all("button", "disabled", true)
          .filter((el) => !el.props?.["aria-label"])
          .map((el) => String(el.props?.["children"])),
      ),
    popup: () => {
      const { primary, more } = selectionToolbar(cfg.getSettings().quickActions);
      return withoutFixed([...primary, ...more].map(({ label }) => label));
    },
    close: () => {
      harness.unmount();
      ctx.restore();
    },
  };
}

describe("设置页划词操作到阅读器浮条", () => {
  let fake: ReturnType<typeof withFakePrefs>;
  let page: Awaited<ReturnType<typeof openSelectionSettings>>;

  beforeEach(async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    fake = withFakePrefs();
    page = await openSelectionSettings();
  });
  afterEach(() => {
    page.close();
    fake.restore();
    mock.timers.reset();
  });

  it("保存无关设置不固化默认操作", () => {
    page.set("outlineWidth", 320);
    mock.timers.tick(300);
    assert.equal(fake.store.get("extensions.gloss.outlineWidth"), 320);
    assert.equal(fake.store.has("extensions.gloss.quickActions"), false);
  });

  it("保存无关设置不覆盖另一窗口刚保存的操作", () => {
    page.cfg.saveSettings({
      quickActions: [{ id: "a", label: "另一窗口", mode: "translate", prompt: "" }],
    });
    page.set("outlineWidth", 340);
    mock.timers.tick(300);
    assert.deepEqual(page.popup(), ["另一窗口"]);
  });

  it("增删改排与恢复默认在 300ms 内落盘，浮条、预览与重开后的列表一致", async () => {
    const steps: Array<[string, () => void, string[]]> = [
      ["改名", () => page.rename(1, "讲解"), ["翻译", "讲解", "总结"]],
      ["下移", () => page.click("↓", 0), ["讲解", "翻译", "总结"]],
      ["上移", () => page.click("↑", 2), ["讲解", "总结", "翻译"]],
      ["添加", () => page.click("添加操作"), ["讲解", "总结", "翻译", "新操作"]],
      ["删除", () => page.click("删除", 1), ["讲解", "翻译", "新操作"]],
      ["恢复默认", () => page.click("恢复默认操作"), ["翻译", "解释", "总结"]],
      // 仅调换默认操作的先后，也属于用户主动选择的顺序。
      ["默认操作换序", () => page.click("↓", 0), ["解释", "翻译", "总结"]],
      ["再次恢复默认", () => page.click("恢复默认操作"), ["翻译", "解释", "总结"]],
    ];
    for (const [name, step, expected] of steps) {
      step();
      mock.timers.tick(300);
      assert.deepEqual(page.preview(), expected, `${name}后的预览`);
      assert.deepEqual(page.popup(), expected, `${name}后的浮条`);
      page.close();
      page = await openSelectionSettings();
      assert.deepEqual(page.rows(), expected, `${name}后重开设置页`);
    }

    page.editPrompt(1, "逐句讲解 {text}");
    mock.timers.tick(300);
    assert.equal(page.cfg.getSettings().quickActions[1].prompt, "逐句讲解 {text}");

    page.click("删除", 2);
    page.click("删除", 1);
    page.click("恢复默认");
    mock.timers.tick(300);
    assert.deepEqual(page.popup(), ["翻译", "解释", "总结"]);
  });

  it("名称或提示词暂时清空的操作不进浮条，重开设置页仍可继续编辑", async () => {
    page.editPrompt(1, "");
    page.rename(2, "");
    mock.timers.tick(300);
    assert.deepEqual(page.preview(), ["翻译"]);
    assert.deepEqual(page.popup(), ["翻译"]);

    page.close();
    page = await openSelectionSettings();
    assert.deepEqual(page.rows(), ["翻译", "解释", ""]);
    page.editPrompt(1, "讲讲 {text}");
    mock.timers.tick(300);
    assert.deepEqual(page.popup(), ["翻译", "解释"]);
  });
});

describe("首选项面板与独立设置窗口同时打开", () => {
  let fake: ReturnType<typeof withFakePrefs>;
  let events: Emitter<GlobalEvent>;
  let a: Awaited<ReturnType<typeof openSelectionSettings>>;
  let b: Awaited<ReturnType<typeof openSelectionSettings>>;

  beforeEach(async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    fake = withFakePrefs();
    events = new Emitter<GlobalEvent>();
    a = await openSelectionSettings(events);
    b = await openSelectionSettings(events);
  });
  afterEach(() => {
    b.close();
    a.close();
    fake.restore();
    mock.timers.reset();
    assert.equal(events.size, 0, "关闭页面后应取消订阅");
  });

  it("另一窗口保存自定义操作后，本页恢复默认并保存能生效", () => {
    a.rename(0, "直译");
    mock.timers.tick(300);
    b.click("恢复默认操作");
    b.click("保存");
    assert.deepEqual(b.popup(), ["翻译", "解释", "总结"]);
  });

  it("另一窗口保存后本页列表与预览随之刷新，再编辑不丢失其改动", () => {
    a.rename(0, "直译");
    mock.timers.tick(300);
    assert.deepEqual(b.preview(), ["直译", "解释", "总结"]);
    b.rename(1, "讲解");
    mock.timers.tick(300);
    assert.deepEqual(b.popup(), ["直译", "讲解", "总结"]);
    assert.deepEqual(a.preview(), ["直译", "讲解", "总结"]);
  });

  it("写入后抛错的权限变更不留存：界面仍为关闭，下次保存写回关闭", () => {
    const save = a.api.saveSettings;
    a.api.saveSettings = (patch) => {
      a.cfg.saveSettings(patch);
      throw new Error("刷新会话失败");
    };
    a.toggleTurbo(true);
    a.api.saveSettings = save;
    assert.equal(a.turbo(), false);
    assert.equal(fake.store.get("extensions.gloss.turbo"), true);
    a.click("保存");
    assert.equal(fake.store.get("extensions.gloss.turbo"), false);
    assert.equal(b.turbo(), false);
  });

  it("同步时保留本页未落盘的编辑，两页不互相触发保存", () => {
    let saves = 0;
    const off = events.on(() => saves++);
    b.set("outlineWidth", 420);
    a.rename(0, "直译");
    a.click("保存");
    assert.equal(b.get("outlineWidth"), 420);
    mock.timers.tick(300);
    assert.equal(fake.store.get("extensions.gloss.outlineWidth"), 420);
    assert.equal(a.get("outlineWidth"), 420);
    mock.timers.tick(3000);
    off();
    assert.equal(saves, 2);
  });

  it("本页保存不把规范化后的值写回输入框", () => {
    a.set("maxReadChars", 50);
    mock.timers.tick(300);
    assert.equal(a.get("maxReadChars"), 50);
    a.rename(0, "直译");
    mock.timers.tick(300);
    assert.equal(a.get("maxReadChars"), 50);
  });

  it("阅读器内改动脉络宽度后，窗口重新聚焦即刷新，恢复默认能生效", () => {
    a.cfg.saveSettings({ outlineWidth: 480 });
    a.focus();
    assert.equal(a.get("outlineWidth"), 480);
    a.set("outlineWidth", 300);
    mock.timers.tick(300);
    assert.equal(fake.store.get("extensions.gloss.outlineWidth"), 300);
  });
});

it("自定义网关只显示所选模型，旧默认解析到首项且不改写偏好", async () => {
  const id = "volcengine/deepseek-v4.1-flash";
  const fake = withFakePrefs({
    "extensions.gloss.baseUrl": "https://gateway.invalid/v1",
    "extensions.gloss.extraModels": id,
  });
  try {
    const llm = await bundleConfigModule(
      "src/core/runtime/llm.ts",
      new Map([["./agents/runner", "export function cliComplete() {}"]]),
    );
    assert.deepEqual(
      llm
        .listModels()
        .filter((m: { source: string }) => m.source === "deepseek")
        .map((m: { id: string }) => m.id),
      [id],
    );
    assert.equal(llm.getModel().id, id);
    assert.equal(fake.store.has("extensions.gloss.model"), false);
  } finally {
    fake.restore();
  }
});

it("默认地址只在未选模型时使用内置目录，指定默认和 CLI 选择优先", async () => {
  const fake = withFakePrefs({ "extensions.gloss.baseUrl": "https://api.deepseek.com/" });
  try {
    const llm = await bundleConfigModule(
      "src/core/runtime/llm.ts",
      new Map([["./agents/runner", "export function cliComplete() {}"]]),
    );
    const ids = () => llm.listModels().map((m: { id: string }) => m.id);
    const { deepseekProvider } = await import("@earendil-works/pi-ai/providers/deepseek");
    assert.deepEqual(
      ids(),
      deepseekProvider()
        .getModels()
        .map((model) => model.id),
    );
    assert.equal(llm.getModel().id, "deepseek-flash");
    fake.store.set("extensions.gloss.extraModels", "first, second, first");
    assert.deepEqual(ids(), ["first", "second"]);
    fake.store.set("extensions.gloss.model", "second");
    assert.equal(llm.getModel().id, "second");
    fake.store.set("extensions.gloss.model", "codex");
    assert.equal(llm.getModel().id, "codex");
    fake.store.set("extensions.gloss.baseUrl", "https://gateway.invalid");
    fake.store.set("extensions.gloss.extraModels", "");
    assert.deepEqual(ids(), []);
  } finally {
    fake.restore();
  }
});
it("全量保存和重开不固化临时默认值，移除模型后旧会话失效，空目录禁止请求", async () => {
  const fake = withFakePrefs({
    "extensions.gloss.baseUrl": "https://gateway.invalid",
    "extensions.gloss.extraModels": "A",
  });
  try {
    const cfg = await bundleConfigModule("src/core/platform/config.ts", new Map());
    const llm = await bundleConfigModule(
      "src/core/runtime/llm.ts",
      new Map([["./agents/runner", "export function cliComplete() {}"]]),
    );
    const session = llm.getModel();
    assert.equal(session.id, "A");
    cfg.saveSettings({ ...cfg.getSettings("draft"), extraModels: "B" });
    assert.equal(fake.store.get("extensions.gloss.model"), "deepseek-flash");
    assert.equal(llm.getModel(session.id).id, "B");
    assert.equal(llm.getModel().id, "B");
    cfg.saveSettings({ ...cfg.getSettings("draft"), extraModels: "" });
    assert.equal(llm.getModel("B").id, "");
    await assert.rejects(llm.completeText({ messages: [] }, { model: "B" }), /请先选择 API 模型/);
    assert.throws(() => llm.streamFn(session, { messages: [] }), /请先选择 API 模型/);
  } finally {
    fake.restore();
  }
});

it("同名模型切换网关后，旧流在注入密钥前终止", async () => {
  const fake = withFakePrefs({
    "extensions.gloss.baseUrl": "https://first.invalid/v1",
    "extensions.gloss.extraModels": "A",
  });
  try {
    const llm = await bundleConfigModule(
      "src/core/runtime/llm.ts",
      new Map([
        ["./agents/runner", "export function cliComplete() {}"],
        [
          "./agents/providers",
          `
          export const CLI_PRESET_MODELS={}, CLI_PROVIDERS={}, EFFORT_ORDER=[];
          export function parseCliModelId(){return null}
          export function parseAgyCatalogJson(){throw Error("API 请求不应解析 CLI 目录")}
          export function cliModelEfforts(){}
          export function cliModelEntries(){}
        `,
        ],
      ]),
    );
    const stale = llm.getModel();
    fake.store.set("extensions.gloss.baseUrl", "https://second.invalid/v1/");
    assert.throws(() => llm.streamFn(stale, { messages: [] }), /API 地址已变更/);
    assert.equal(llm.getModel().baseUrl, "https://second.invalid/v1");
    await assert.rejects(llm.completeText({ messages: [] }, { model: "A" }), /尚未配置 API Key/);
  } finally {
    fake.restore();
  }
});
