import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

interface FakeVNode {
  type: ((props: Record<string, unknown>) => FakeVNode | null) | string;
  props?: Record<string, unknown>;
}

function collectText(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object") return "";
  if (Array.isArray(node)) return node.map(collectText).join("");
  const v = node as { props?: Record<string, unknown> };
  return collectText(v.props?.["children"]);
}

function hasNoticeWithText(node: unknown, text: string): boolean {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some((child) => hasNoticeWithText(child, text));
  const v = node as { type?: unknown; props?: Record<string, unknown> };
  if (typeof v.type === "function" && v.type.name === "Notice") {
    if (collectText(v.props?.["children"]).includes(text)) return true;
  }
  return hasNoticeWithText(v.props?.["children"], text);
}

interface FakeTool {
  name: string;
  label?: string;
  description?: string;
  execute: (callId: string, args: Record<string, unknown>) => Promise<unknown>;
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

describe("Ticket #119 空保护与已删除批注过滤", () => {
  it("PanelApp 在 api 缺失时直接渲染空态提示而不触发 hooks 错误", async () => {
    const state: { rendered: FakeVNode | null } = { rendered: null };
    const restoreLocation = setTempGlobal("location", { search: "" });
    const restoreDocument = setTempGlobal("document", { getElementById: () => ({ id: "app" }) });
    const restoreGuard = setTempGlobal("__glossChatGuard", {
      setRendered: (v: FakeVNode | null) => {
        state.rendered = v;
      },
    });
    const stubs = new Map<string, string>([
      [
        "preact",
        `export const render = (v) => globalThis.__glossChatGuard.setRendered(v); export const h = (type, props, ...children) => ({ type, props: { ...props, children } });`,
      ],
      [
        "preact/jsx-runtime",
        `export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx; export const Fragment = Symbol("Fragment");`,
      ],
      [
        "preact/hooks",
        `
        const fail = () => { throw new Error("hook should not run when api is missing"); };
        export const useCallback = fail;
        export const useEffect = fail;
        export const useMemo = fail;
        export const useRef = fail;
        export const useState = fail;
        `,
      ],
      [
        "./api",
        `export const clone = (x) => x; export const getApi = () => null; export const subscribe = () => () => {};`,
      ],
      ["./quick", `export const QuickApp = () => null;`],
      [
        "./session-hooks",
        `
        export const resolveAnnotationEvent = () => null;
        export const useBindLinkHandler = () => {};
        export const useGlobalEvents = () => {};
        export const useSession = () => ({ snap: null, runtime: null });
        export const useSettings = () => ({ settings: {}, models: [] });
        `,
      ],
      ["./reading", `export const Reading = () => null;`],
      [
        "./components",
        `export const ActivityBar = () => null; export const AutoScroll = () => null; export const Composer = () => null; export const MessageList = () => null; export const textOf = () => "";`,
      ],
      [
        "./ui",
        `export const Button = () => null; export const Chip = () => null; export const Dropdown = () => null; export const Icon = () => null; export const IconButton = () => null; export const Menu = () => null; export const MenuItem = () => null; export const Notice = () => null; export const Toast = () => null; export const useNotice = () => ({ notice: null, show() {}, error() {}, success() {}, clear() {} });`,
      ],
    ]);
    try {
      await bundleAndImport("src/web/chat.tsx", stubs, { jsx: true, fresh: true });
      const rendered = state.rendered;
      assert.ok(rendered && typeof rendered.type === "function");
      const out = rendered.type(rendered.props ?? {});
      assert.ok(out);
      assert.equal(out.type, "div");
      assert.equal(out.props?.["class"], "empty");
      assert.equal(out.props?.["children"], "插件核心未加载");
    } finally {
      restoreGuard();
      restoreLocation();
      restoreDocument();
    }
  });

  it("search_annotations SQL 排除 deletedItems 中的已删除批注、父附件及顶层父论文", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const restoreZotero = setTempGlobal("Zotero", {
      DB: {
        columnQueryAsync: async (sql: string, params: unknown[]) => {
          queries.push({ sql, params });
          return [];
        },
      },
      Items: { getAsync: async () => [] },
    });
    const stubs = new Map<string, string>([
      [
        "./annotate",
        `export const createHighlight = async () => ({}); export const deleteAnnotation = async () => ({}); export const getAnnotations = async () => []; export const changeAnnotation=async()=>{}; export const updateAnnotationComment = async () => {};`,
      ],
      ["../pdf/paper", `export const paperTitle = () => ""; export const topLevelItem = (x) => x;`],
      [
        "../integrations/common",
        `export const clip = (s) => s; export const itemKeyParam = undefined; export const ok = (t, d) => ({ content: [{ type: "text", text: t }], details: d }); export const resolvePaperItem = () => null; export const tool = (t) => t;`,
      ],
    ]);
    try {
      const mod = await bundleAndImport("src/core/annotation/annotation-tools.ts", stubs, {
        fresh: true,
      });
      const tools: FakeTool[] = mod.annotationTools({
        paper: { libraryID: 7, itemKey: "P1" },
        sessionId: "s1",
        notify() {},
      });
      const searchAnn = tools.find((t) => t.name === "search_annotations");
      assert.ok(searchAnn);
      assert.equal(searchAnn.label, "搜索当前文库批注");
      assert.match(searchAnn.description ?? "", /current library/);
      await searchAnn.execute("tc1", { query: "attention", limit: 10 });
      assert.equal(queries.length, 1);
      const first = queries[0];
      assert.ok(first !== undefined);
      assert.equal(first.params[0], 7);
      assert.match(first.sql, /WHERE\s+I\.libraryID\s*=\s*\?/i);
      assert.match(
        first.sql,
        /LEFT\s+JOIN\s+itemAttachments\s+ATT\s+ON\s+ATT\.itemID\s*=\s*IA\.parentItemID/i,
      );
      assert.match(
        first.sql,
        /I\.itemID\s+NOT\s+IN\s*\(\s*SELECT\s+itemID\s+FROM\s+deletedItems\s*\)/i,
      );
      assert.match(
        first.sql,
        /IA\.parentItemID\s+NOT\s+IN\s*\(\s*SELECT\s+itemID\s+FROM\s+deletedItems\s*\)/i,
      );
      assert.match(
        first.sql,
        /ATT\.parentItemID\s+IS\s+NULL\s+OR\s+ATT\.parentItemID\s+NOT\s+IN\s*\(\s*SELECT\s+itemID\s+FROM\s+deletedItems\s*\)/i,
      );
    } finally {
      restoreZotero();
    }
  });
});

describe("PanelApp 缺密钥横幅", () => {
  it("仅在默认 DeepSeek 官方地址下提示，兼容空白/大小写/多尾斜杠且不误伤自定义网关", async () => {
    const state: { rendered: FakeVNode | null } = { rendered: null };
    const defaultModels = [
      { id: "deepseek-flash", source: "deepseek", name: "Flash", thinkingLevels: ["low"] },
    ];
    const settingsState: {
      settings: { apiKey: string; baseUrl: string; model: string; thinkingLevel: string };
      models: typeof defaultModels;
    } = {
      settings: { apiKey: "", baseUrl: "", model: "deepseek-flash", thinkingLevel: "low" },
      models: defaultModels,
    };
    const restoreLocation = setTempGlobal("location", { search: "" });
    const restoreDocument = setTempGlobal("document", { getElementById: () => ({ id: "app" }) });
    const restoreGuard = setTempGlobal("__glossChatBanner", {
      setRendered: (v: FakeVNode | null) => {
        state.rendered = v;
      },
      getSettingsState: () => settingsState,
    });
    const fakeCtx = {
      ref: { libraryID: 1, itemKey: "P1" },
      title: "Paper",
      source: "reader",
      attachmentID: 10,
    };
    const restoreApi = setTempGlobal("__glossChatFakeApi", {
      context: {
        get: () => fakeCtx,
        changes: { on: () => () => {} },
        suggestions: () => [],
      },
      openSettings() {},
    });
    const stubs = new Map<string, string>([
      [
        "preact",
        `export const render = (v) => globalThis.__glossChatBanner.setRendered(v); export const h = (type, props, ...children) => ({ type, props: { ...props, children } });`,
      ],
      [
        "preact/jsx-runtime",
        `export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx; export const Fragment = Symbol("Fragment");`,
      ],
      [
        "preact/hooks",
        `
        export const useCallback = (fn) => fn;
        export const useEffect = () => {};
        export const useMemo = (fn) => fn();
        export const useRef = (init) => ({ current: init });
        export const useState = (init) => [typeof init === "function" ? init() : init, () => {}];
        `,
      ],
      [
        "./api",
        `export const clone = (x) => x; export const getApi = () => globalThis.__glossChatFakeApi; export const subscribe = () => () => {};`,
      ],
      ["./quick", `export const QuickApp = () => null;`],
      [
        "./session-hooks",
        `
        export const resolveAnnotationEvent = () => null;
        export const useBindLinkHandler = () => {};
        export const useGlobalEvents = () => {};
        export const useSession = () => ({ snap: null, runtime: null, restoreRef: { current: null }, undo: async () => {} });
        export const useSettings = () => globalThis.__glossChatBanner.getSettingsState();
        `,
      ],
      ["./reading", `export const Reading = () => null;`],
      [
        "./components",
        `export const ActivityBar = () => null; export const AutoScroll = () => null; export const Composer = () => null; export const MessageList = () => null; export const textOf = () => "";`,
      ],
      [
        "./ui",
        `export const Button = () => null; export const Chip = () => null; export const Dropdown = () => null; export const Icon = () => null; export const IconButton = () => null; export const Menu = () => null; export const MenuItem = () => null; export const Notice = () => null; export const Toast = () => null; export const useNotice = () => ({ notice: null, show() {}, error() {}, success() {}, clear() {} });`,
      ],
    ]);
    try {
      // 仅打包一次 chat.tsx，切换 settingsState 复用同一组件入口断言全部场景
      await bundleAndImport("src/web/chat.tsx", stubs, { jsx: true, fresh: true });
      const root = state.rendered;
      assert.ok(root && typeof root.type === "function");

      const renderBanner = (
        next: typeof settingsState.settings,
        models: typeof defaultModels = defaultModels,
      ) => {
        settingsState.settings = next;
        settingsState.models = models;
        const inner = (root.type as (props: Record<string, unknown>) => FakeVNode | null)(
          root.props ?? {},
        );
        assert.ok(inner && typeof inner.type === "function");
        const tree = inner.type(inner.props ?? {});
        return hasNoticeWithText(tree, "使用 AI 前请配置模型。");
      };

      const base = { apiKey: "", baseUrl: "", model: "deepseek-flash", thinkingLevel: "low" };
      assert.equal(renderBanner({ ...base, baseUrl: "" }), true);
      assert.equal(renderBanner({ ...base, baseUrl: "   " }), true);
      assert.equal(renderBanner({ ...base, baseUrl: "https://api.deepseek.com" }), true);
      assert.equal(renderBanner({ ...base, baseUrl: "https://api.deepseek.com/" }), true);
      assert.equal(renderBanner({ ...base, baseUrl: "https://api.deepseek.com///" }), true);
      assert.equal(renderBanner({ ...base, baseUrl: "HTTPS://API.DEEPSEEK.COM" }), true);
      assert.equal(renderBanner({ ...base, baseUrl: "  HTTPS://Api.DeepSeek.Com///  " }), true);
      assert.equal(renderBanner({ ...base, baseUrl: "http://localhost:11434/v1" }), false);
      assert.equal(renderBanner({ ...base, baseUrl: "https://gateway.example/v1" }), false);
      assert.equal(renderBanner({ ...base, apiKey: "sk-test", baseUrl: "" }), false);
      assert.equal(
        renderBanner({ ...base, model: "codex:default", baseUrl: "" }, [
          { id: "codex:default", source: "codex", name: "Codex", thinkingLevels: [] },
        ]),
        false,
      );
    } finally {
      restoreApi();
      restoreGuard();
      restoreLocation();
      restoreDocument();
    }
  });
});
