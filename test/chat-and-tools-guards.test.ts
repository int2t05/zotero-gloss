import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

interface FakeVNode {
  type: ((props: Record<string, unknown>) => FakeVNode) | string;
  props?: Record<string, unknown>;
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
