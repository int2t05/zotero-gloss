import assert from "node:assert/strict";
import path from "node:path";
import { describe, it, mock } from "node:test";
import * as esbuild from "esbuild";

const root = path.resolve(import.meta.dirname, "..");

let importSeq = 0;

async function bundleAndImport(entry: string, stubs: Map<string, string>) {
  const res = await esbuild.build({
    entryPoints: [path.join(root, entry)],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    jsx: "automatic",
    jsxImportSource: "preact",
    plugins: [
      {
        name: "stub-deps",
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) => {
            if (stubs.has(args.path)) return { path: args.path, namespace: "stub" };
            return null;
          });
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubs.get(args.path) ?? "",
            loader: "js",
          }));
        },
      },
    ],
  });
  const first = res.outputFiles[0];
  if (first === undefined) throw new Error("esbuild produced no output file");
  const code = `${first.text}\n// nonce:${++importSeq}`;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}

/** 构造最小内存 Zotero.Prefs 替身。 */
function withFakePrefs(initial: Record<string, any> = {}) {
  const store = new Map<string, any>(Object.entries(initial));
  const prevZotero = (globalThis as any).Zotero;
  (globalThis as any).Zotero = {
    Prefs: {
      get: (key: string) => store.get(key),
      set: (key: string, value: any) => {
        store.set(key, value);
      },
    },
  };
  return {
    store,
    restore: () => {
      (globalThis as any).Zotero = prevZotero;
    },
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
      const cfg = await bundleAndImport("src/core/config.ts", new Map());
      let s = cfg.getSettings();
      assert.equal(s.apiKey, "");
      assert.equal(s.baseUrl, "https://api.deepseek.com");
      assert.equal(s.maxReadChars, 8000);
      assert.deepEqual(s.quickActions, cfg.DEFAULT_QUICK_ACTIONS);

      fake.store.set("extensions.gloss.maxReadChars", 10);
      assert.equal(cfg.getSettings().maxReadChars, 1000);

      fake.store.set("extensions.gloss.maxReadChars", 999999);
      assert.equal(cfg.getSettings().maxReadChars, 50000);

      // 空数组回退默认动作；非空数组但全部条目无效时当前实现过滤后返回 []
      fake.store.set("extensions.gloss.quickActions", JSON.stringify([]));
      assert.deepEqual(cfg.getSettings().quickActions, cfg.DEFAULT_QUICK_ACTIONS);

      fake.store.set(
        "extensions.gloss.quickActions",
        JSON.stringify([
          { label: "", mode: "agent", prompt: "x" },
          { label: "缺少提示词", mode: "agent", prompt: "" },
        ]),
      );
      assert.deepEqual(cfg.getSettings().quickActions, []);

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
      const cfg = await bundleAndImport("src/core/config.ts", new Map());
      cfg.saveSettings({
        readingSize: 20,
        quickActions: [{ id: "q1", label: "总结", mode: "agent", prompt: "{text}" }],
        unknownSecret: "should-not-be-written",
      } as any);

      assert.equal(fake.store.get("extensions.gloss.readingSize"), 20);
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
});

/** 构造用于驱动 Settings 组件自动保存契约的最小 Preact + DOM/window 替身。 */
function createSettingsAppHarness(initial: Record<string, any>) {
  const saved: any[] = [];
  const windowListeners = new Map<string, Set<(...args: any[]) => void>>();
  let statusUpdates = 0;

  const states: any[] = [];
  const refs: Array<{ current: any }> = [];
  const effects: Array<{
    deps: any[] | undefined;
    cleanup?: (() => void) | undefined;
    fn: (() => (() => void) | undefined) | null;
  }> = [];
  let stateCursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  let rootComponent: ((props: any) => any) | null = null;
  let lastReadingProps: any = null;
  let disposed = false;

  const depsEqual = (a?: any[], b?: any[]) =>
    !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

  /** 递归展开最小 vnode 树，使函数子组件（如 ReadingSection）得以收到 props。 */
  function walkVNode(node: any) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walkVNode(item);
      return;
    }
    if (typeof node.type === "function") {
      walkVNode(node.type(node.props ?? {}));
      return;
    }
    walkVNode(node.props?.children);
  }

  function renderTree() {
    if (disposed || !rootComponent) return;
    stateCursor = 0;
    refCursor = 0;
    effectCursor = 0;
    const vnode = rootComponent({});
    walkVNode(vnode);
    // 依次运行本轮待执行的 effect（简化同步调度）
    for (const eff of effects) {
      if (eff.fn) {
        const fn = eff.fn;
        eff.fn = null as any;
        if (typeof eff.cleanup === "function") eff.cleanup();
        eff.cleanup = fn();
      }
    }
  }

  const harness = {
    saved,
    getStatusUpdates: () => statusUpdates,
    getReadingProps: () => lastReadingProps,
    setReadingProps: (p: any) => {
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
    render: (vnode: any) => {
      rootComponent = vnode.type;
      renderTree();
    },
    useState: (init: any) => {
      const idx = stateCursor++;
      if (idx >= states.length) {
        states.push(typeof init === "function" ? init() : init);
      }
      const setState = (val: any) => {
        if (idx === 3) statusUpdates++;
        const next = typeof val === "function" ? val(states[idx]) : val;
        if (!Object.is(states[idx], next)) {
          states[idx] = next;
          renderTree();
        }
      };
      return [states[idx], setState];
    },
    useRef: (init: any) => {
      const idx = refCursor++;
      if (idx >= refs.length) refs.push({ current: init });
      return refs[idx];
    },
    useMemo: (fn: () => any) => fn(),
    useEffect: (fn: () => (() => void) | undefined, deps?: any[]) => {
      const idx = effectCursor++;
      const prev = effects[idx];
      if (!prev || !deps || !depsEqual(prev.deps, deps)) {
        effects[idx] = { deps, cleanup: prev?.cleanup, fn };
      }
    },
    api: {
      getSettings: () => initial,
      saveSettings: (next: any) => {
        saved.push(next);
      },
      readingDefaults: () => ({ layout: { readingSize: 17 } }),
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

  (globalThis as any).__glossSettingsHarness = harness;
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;

  (globalThis as any).window = {
    matchMedia: () => ({
      matches: false,
      media: "(prefers-color-scheme: dark)",
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener: (type: string, fn: (...args: any[]) => void) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: any[]) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
  };
  (globalThis as any).document = {
    getElementById: () => ({}),
    querySelectorAll: () => [],
    querySelector: () => null,
    documentElement: { toggleAttribute() {} },
  };

  const stubs = new Map<string, string>([
    [
      "preact",
      `export const render = (v) => globalThis.__glossSettingsHarness.render(v); export const h = (type, props, ...children) => ({ type, props: { ...props, children } });`,
    ],
    [
      "preact/jsx-runtime",
      `export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx; export const Fragment = Symbol("Fragment");`,
    ],
    [
      "preact/hooks",
      `
      const h = () => globalThis.__glossSettingsHarness;
      export const useState = (i) => h().useState(i);
      export const useRef = (i) => h().useRef(i);
      export const useMemo = (f, d) => h().useMemo(f, d);
      export const useEffect = (f, d) => h().useEffect(f, d);
    `,
    ],
    [
      "./api",
      `export const clone = (x) => JSON.parse(JSON.stringify(x)); export const getApi = () => globalThis.__glossSettingsHarness.api;`,
    ],
    ["./ui", `export const Dropdown = () => null;`],
    [
      "./settings/controls",
      `
      export const Field = () => null;
      export const Toggle = () => null;
      export const modelOptions = () => [];
      export const parseJsonList = () => [];
      export const splitIds = () => [];
    `,
    ],
    [
      "./settings/ReadingSection",
      `export const ReadingSection = (props) => { globalThis.__glossSettingsHarness.setReadingProps(props); return null; };`,
    ],
    ["./settings/WorkspaceSection", `export const WorkspaceSection = () => null;`],
  ]);

  const restore = () => {
    delete (globalThis as any).__glossSettingsHarness;
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
  };

  return { harness, stubs, restore };
}

describe("Settings 自动保存契约", () => {
  it("初始化不误触发保存；300ms 防抖合并多次修改为一次落盘", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const ctx = createSettingsAppHarness({
      model: "deepseek-flash",
      readingSize: 17,
      readingColors: "",
      quickActions: [],
      apiKey: "",
    });
    try {
      await bundleAndImport("src/web/settings.tsx", ctx.stubs);
      assert.equal(ctx.harness.saved.length, 0);

      // 连续修改两次，每次间隔不足 300ms
      const { set } = ctx.harness.getReadingProps();
      set("readingSize", 18);
      mock.timers.tick(200);
      assert.equal(ctx.harness.saved.length, 0);

      set("readingSize", 21);
      mock.timers.tick(250);
      assert.equal(ctx.harness.saved.length, 0);

      mock.timers.tick(50);
      assert.equal(ctx.harness.saved.length, 1);
      assert.equal(ctx.harness.saved[0].readingSize, 21);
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
      readingSize: 17,
      readingColors: "",
      quickActions: [],
      apiKey: "",
    });
    try {
      await bundleAndImport("src/web/settings.tsx", ctx.stubs);
      const { set } = ctx.harness.getReadingProps();

      // 1) 未满 300ms 触发 pagehide，立即冲刷一次
      set("readingSize", 19);
      assert.equal(ctx.harness.saved.length, 0);
      ctx.harness.triggerWindowEvent("pagehide");
      assert.equal(ctx.harness.saved.length, 1);
      assert.equal(ctx.harness.saved[0].readingSize, 19);

      // 已落盘后到定时器周期不再重复保存
      mock.timers.tick(500);
      assert.equal(ctx.harness.saved.length, 1);

      // 2) 再次修改后立即卸载，静默落盘且不增加 status 更新
      set("readingSize", 22);
      const statusBeforeUnmount = ctx.harness.getStatusUpdates();
      ctx.harness.unmount();
      assert.equal(ctx.harness.saved.length, 2);
      assert.equal(ctx.harness.saved[1].readingSize, 22);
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
