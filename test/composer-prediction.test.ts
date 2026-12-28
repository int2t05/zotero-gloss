import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import * as esbuild from "esbuild";

const root = path.resolve(import.meta.dirname, "..");

interface FakeVNode {
  type: ((props: Record<string, unknown>) => unknown) | string;
  props: Record<string, unknown>;
}

function isVNode(value: unknown): value is FakeVNode {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    "props" in value &&
    typeof (value as FakeVNode).props === "object"
  );
}

function findOne(node: unknown, match: (v: FakeVNode) => boolean): FakeVNode | undefined {
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findOne(item, match);
      if (hit) return hit;
    }
    return undefined;
  }
  if (!isVNode(node)) return undefined;
  if (match(node)) return node;
  return findOne(node.props["children"], match);
}

function textContent(node: unknown): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (isVNode(node)) return textContent(node.props["children"]);
  return "";
}

function makeListenerTarget() {
  const listeners = new Map<string, Set<() => void>>();
  const adds: string[] = [];
  const removes: string[] = [];
  return {
    adds,
    removes,
    addEventListener(type: string, fn: () => void) {
      adds.push(type);
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      removes.push(type);
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
  };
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

async function loadComposerHarness() {
  const stubs = new Map<string, string>([
    [
      "preact/jsx-runtime",
      `export const Fragment = (p) => p.children;
       export const jsx = (type, props) => ({ type, props: props ?? {} });
       export const jsxs = jsx;`,
    ],
    [
      "preact/hooks",
      `const stateSlots = [];
       const refSlots = [];
       const cbSlots = [];
       const effectSlots = [];
       let stateIdx = 0;
       let refIdx = 0;
       let cbIdx = 0;
       let effectIdx = 0;
       let pendingEffects = [];
       export function __beginRender() {
         stateIdx = 0;
         refIdx = 0;
         cbIdx = 0;
         effectIdx = 0;
         pendingEffects = [];
       }
       export function __flushEffects() {
         for (const task of pendingEffects) task();
         pendingEffects = [];
       }
       export function __unmount() {
         for (const slot of effectSlots) {
           if (slot?.cleanup) slot.cleanup();
           if (slot) slot.cleanup = undefined;
         }
         effectSlots.length = 0;
         stateSlots.length = 0;
         refSlots.length = 0;
         cbSlots.length = 0;
       }
       export function useState(init) {
         const i = stateIdx++;
         if (!(i in stateSlots)) stateSlots[i] = typeof init === "function" ? init() : init;
         return [stateSlots[i], (v) => { stateSlots[i] = typeof v === "function" ? v(stateSlots[i]) : v; }];
       }
       export function useRef(init) {
         const i = refIdx++;
         if (!(i in refSlots)) refSlots[i] = { current: init };
         return refSlots[i];
       }
       export function useCallback(fn, deps) {
         const i = cbIdx++;
         const prev = cbSlots[i];
         const same =
           prev &&
           deps &&
           prev.deps &&
           deps.length === prev.deps.length &&
           deps.every((d, k) => Object.is(d, prev.deps[k]));
         if (same) return prev.fn;
         cbSlots[i] = { fn, deps };
         return fn;
       }
       function scheduleEffect(fn, deps) {
         const i = effectIdx++;
         const prev = effectSlots[i];
         const same =
           prev &&
           deps &&
           prev.deps &&
           deps.length === prev.deps.length &&
           deps.every((d, k) => Object.is(d, prev.deps[k]));
         if (same) return;
         pendingEffects.push(() => {
           if (prev?.cleanup) prev.cleanup();
           const cleanup = fn();
           effectSlots[i] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
         });
       }
       export const useEffect = scheduleEffect;
       export const useLayoutEffect = scheduleEffect;`,
    ],
    ["../ui", `export const Icon = () => null; export const IconButton = () => null;`],
  ]);

  const res = await esbuild.build({
    stdin: {
      contents: `
        export { Composer } from "./src/web/components/Composer.tsx";
        export { __beginRender, __flushEffects, __unmount } from "preact/hooks";
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    jsx: "automatic",
    jsxImportSource: "preact",
    plugins: [
      {
        name: "stub-composer-test",
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) =>
            stubs.has(args.path) ? { path: args.path, namespace: "stub" } : null,
          );
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
            const contents = stubs.get(args.path);
            if (contents === undefined) throw new Error(`Missing stub for ${args.path}`);
            return { contents, loader: "js" };
          });
        },
      },
    ],
  });
  const first = res.outputFiles[0];
  assert.ok(first !== undefined);
  return import(
    `data:text/javascript;base64,${Buffer.from(first.text).toString("base64")}`
  ) as Promise<{
    Composer: (props: Record<string, unknown>) => unknown;
    __beginRender: () => void;
    __flushEffects: () => void;
    __unmount: () => void;
  }>;
}

describe("Composer 输入补全取消与 IME 监听解耦", () => {
  it("predictResetKey/predict/busy 变化时立即取消挂起预测，但不重绑 IME 监听且使用最新回调", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const fakeWindow = makeListenerTarget();
    const restoreWindow = setTempGlobal("window", fakeWindow);
    const { Composer, __beginRender, __flushEffects, __unmount } = await loadComposerHarness();

    const taEl = {
      ...makeListenerTarget(),
      value: "",
      selectionStart: 0,
      scrollHeight: 34,
      style: { height: "" },
      focus() {},
    };

    const calls: string[] = [];
    let aborted = 0;
    const predict1 = (prefix: string) => {
      calls.push(`p1:${prefix}`);
      return {
        result: Promise.resolve("后续一"),
        abort: () => {
          aborted++;
        },
      };
    };
    const predict2 = (prefix: string) => {
      calls.push(`p2:${prefix}`);
      return {
        result: Promise.resolve("后续二"),
        abort: () => {
          aborted++;
        },
      };
    };

    const render = (props: Record<string, unknown>) => {
      __beginRender();
      const tree = Composer({ onSend: async () => true, busy: false, ...props });
      const taNode = findOne(tree, (v) => v.type === "textarea");
      assert.ok(taNode);
      const refObj = taNode.props["ref"] as { current: unknown };
      refObj.current = taEl;
      __flushEffects();
      return { tree, taNode };
    };

    try {
      const key1 = { settings: { model: "m1" }, version: 1 };
      const key2 = { settings: { model: "m1" }, version: 2 };

      // 首次挂载仅绑定一次 IME 与 unload 监听
      let view = render({ predict: predict1, predictResetKey: key1 });
      assert.deepEqual(taEl.adds, ["compositionstart", "compositionend"]);
      assert.deepEqual(taEl.removes, []);
      assert.deepEqual(fakeWindow.adds, ["unload"]);

      // 触发输入并在 600ms 后发起预测任务
      taEl.value = "本文的";
      taEl.selectionStart = taEl.value.length;
      (view.taNode.props["onInput"] as (e: { currentTarget: typeof taEl }) => void)({
        currentTarget: taEl,
      });
      t.mock.timers.tick(600);
      await Promise.resolve();
      assert.deepEqual(calls, ["p1:本文的"]);

      // 仅 predictResetKey 变化（模拟 settings 或 snap.version 变更）时立即取消预测，不重绑 IME
      render({ predict: predict1, predictResetKey: key2 });
      assert.equal(aborted, 1, "predictResetKey 变化应中止挂起预测");
      assert.deepEqual(taEl.adds, ["compositionstart", "compositionend"]);
      assert.deepEqual(taEl.removes, []);
      view = render({ predict: predict1, predictResetKey: key2 });
      assert.equal(
        findOne(view.tree, (v) => v.props["class"] === "prediction"),
        undefined,
      );

      // 再次输入并等待补全，切换 predict 回调与 busy 后应取消预测且仍不重绑 IME
      taEl.value = "第二段";
      taEl.selectionStart = taEl.value.length;
      (view.taNode.props["onInput"] as (e: { currentTarget: typeof taEl }) => void)({
        currentTarget: taEl,
      });
      t.mock.timers.tick(600);
      await Promise.resolve();
      assert.equal(calls.length, 2);

      view = render({ predict: predict2, busy: true, predictResetKey: key2 });
      assert.equal(aborted, 2, "predict/busy 变化应中止挂起预测");
      assert.deepEqual(taEl.adds, ["compositionstart", "compositionend"]);
      assert.deepEqual(taEl.removes, []);

      // 恢复 idle 并触发 IME compositionstart -> compositionend，应调用最新的 predict2
      render({ predict: predict2, busy: false, predictResetKey: key2 });
      taEl.dispatch("compositionstart");
      taEl.value = "实验";
      taEl.selectionStart = taEl.value.length;
      taEl.dispatch("compositionend");
      t.mock.timers.tick(600);
      await Promise.resolve();
      assert.equal(calls.at(-1), "p2:实验");

      // 展示预测文案后再变 predictResetKey，确认提示文本立即清空
      view = render({ predict: predict2, busy: false, predictResetKey: key2 });
      const pred = findOne(view.tree, (v) => v.props["class"] === "prediction");
      assert.match(textContent(pred), /后续二/);
      const key3 = { settings: {}, version: 3 };
      render({ predict: predict2, busy: false, predictResetKey: key3 });
      assert.equal(aborted, 3, "展示预测文案后 predictResetKey 变化应立即中止并清空");
      view = render({ predict: predict2, busy: false, predictResetKey: key3 });
      assert.equal(
        findOne(view.tree, (v) => v.props["class"] === "prediction"),
        undefined,
      );

      // 卸载时清理监听并中止新的挂起预测
      taEl.value = "卸载前";
      taEl.selectionStart = taEl.value.length;
      (view.taNode.props["onInput"] as (e: { currentTarget: typeof taEl }) => void)({
        currentTarget: taEl,
      });
      t.mock.timers.tick(600);
      await Promise.resolve();
      __unmount();
      assert.deepEqual(taEl.removes, ["compositionstart", "compositionend"]);
      assert.deepEqual(fakeWindow.removes, ["unload"]);
      assert.equal(aborted, 4);
    } finally {
      __unmount();
      restoreWindow();
    }
  });

  it("PanelApp 在 settings 引用或 snap.version 变化时不重建 predict，但更新 predictResetKey", async () => {
    const state: {
      rendered: FakeVNode | null;
      composerProps: Record<string, unknown> | null;
      settings: Record<string, unknown>;
      snap: Record<string, unknown>;
    } = {
      rendered: null,
      composerProps: null,
      settings: { model: "m1", inputPrediction: true, apiKey: "k", thinkingLevel: "off" },
      snap: {
        meta: { id: "s1", title: "会话", updated: 1 },
        messages: [],
        streaming: null,
        pendingTools: [],
        activeTools: [],
        isStreaming: false,
        queued: [],
        modelId: "m1",
        thinkingLevel: "off",
        canDistillMemory: true,
        version: 1,
      },
    };
    const restoreLocation = setTempGlobal("location", { search: "" });
    const restoreDocument = setTempGlobal("document", { getElementById: () => ({ id: "app" }) });
    const restoreCtx = setTempGlobal("__glossChatTest", {
      state,
      setRendered: (v: FakeVNode) => {
        state.rendered = v;
      },
      setComposerProps: (p: Record<string, unknown>) => {
        state.composerProps = p;
      },
    });
    const ctx = {
      ref: { libraryID: 1, itemKey: "P1" },
      attachmentID: 10,
      source: "reader",
      title: "论文",
    };
    const stubs = new Map<string, string>([
      ["preact", `export const render = (v) => globalThis.__glossChatTest.setRendered(v);`],
      [
        "preact/jsx-runtime",
        `export const Fragment = (p) => p.children;
         export const jsx = (type, props) => ({ type, props: props ?? {} });
         export const jsxs = jsx;`,
      ],
      [
        "preact/hooks",
        `const stateSlots = [];
         const memoSlots = [];
         const refSlots = [];
         const effectSlots = [];
         let stateIdx = 0;
         let memoIdx = 0;
         let refIdx = 0;
         let effectIdx = 0;
         export function __beginRender() { stateIdx = 0; memoIdx = 0; refIdx = 0; effectIdx = 0; }
         export function useState(init) {
           const i = stateIdx++;
           if (!(i in stateSlots)) stateSlots[i] = typeof init === "function" ? init() : init;
           return [stateSlots[i], (v) => { stateSlots[i] = typeof v === "function" ? v(stateSlots[i]) : v; }];
         }
         export function useRef(init) {
           const i = refIdx++;
           if (!(i in refSlots)) refSlots[i] = { current: init };
           return refSlots[i];
         }
         export function useMemo(fn, deps) {
           const i = memoIdx++;
           const prev = memoSlots[i];
           const same = prev && deps && prev.deps && deps.length === prev.deps.length &&
             deps.every((d, k) => Object.is(d, prev.deps[k]));
           if (same) return prev.val;
           const val = fn();
           memoSlots[i] = { deps, val };
           return val;
         }
         export const useCallback = (fn, deps) => useMemo(() => fn, deps);
         export function useEffect(fn, deps) {
           const i = effectIdx++;
           const prev = effectSlots[i];
           const same = prev && deps && prev.deps && deps.length === prev.deps.length &&
             deps.every((d, k) => Object.is(d, prev.deps[k]));
           if (same) return;
           effectSlots[i] = { deps };
           fn();
         }`,
      ],
      [
        "./api",
        `export const clone = (x) => x;
         export const subscribe = () => () => {};
         export const getApi = () => ({
           context: { get: () => (${JSON.stringify(ctx)}), suggestions: () => [], changes: {} },
           sessions: { predict: () => null, list: async () => [], activeSessionId: async () => null },
           events: {},
         });`,
      ],
      ["./quick", `export const QuickApp = () => null;`],
      [
        "./session-hooks",
        `export const resolveAnnotationEvent = () => null;
         export const useBindLinkHandler = () => {};
         export const useGlobalEvents = () => {};
         export const useSession = () => ({ snap: globalThis.__glossChatTest.state.snap, runtime: null, restoreRef: { current: null }, undo: async () => {} });
         export const useSettings = () => ({ settings: globalThis.__glossChatTest.state.settings, models: [] });`,
      ],
      ["./reading", `export const Reading = () => null;`],
      [
        "./components",
        `export const ActivityBar = () => null;
         export const AutoScroll = (p) => p.children;
         export const Composer = (p) => { globalThis.__glossChatTest.setComposerProps(p); return null; };
         export const MessageList = () => null;
         export const textOf = () => "";`,
      ],
      [
        "./ui",
        `export const Button = () => null;
         export const Chip = () => null;
         export const Dropdown = () => null;
         export const Icon = () => null;
         export const IconButton = () => null;
         export const Menu = () => null;
         export const MenuItem = () => null;
         export const Notice = () => null;
         export const Toast = () => null;
         export const useNotice = () => ({ notice: null, show() {}, error() {}, success() {}, clear() {} });`,
      ],
    ]);

    try {
      const res = await esbuild.build({
        stdin: {
          contents: `
            import "./src/web/chat.tsx";
            export { __beginRender } from "preact/hooks";
          `,
          resolveDir: root,
          loader: "ts",
        },
        bundle: true,
        format: "esm",
        platform: "node",
        write: false,
        jsx: "automatic",
        jsxImportSource: "preact",
        plugins: [
          {
            name: "stub-chat-prediction-test",
            setup(build) {
              build.onResolve({ filter: /.*/ }, (args) =>
                stubs.has(args.path) ? { path: args.path, namespace: "stub" } : null,
              );
              build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
                const contents = stubs.get(args.path);
                if (contents === undefined) throw new Error(`Missing stub for ${args.path}`);
                return { contents, loader: "js" };
              });
            },
          },
        ],
      });
      const first = res.outputFiles[0];
      assert.ok(first !== undefined);
      const { __beginRender } = (await import(
        `data:text/javascript;base64,${Buffer.from(first.text).toString("base64")}`
      )) as { __beginRender: () => void };

      const renderPanel = () => {
        state.composerProps = null;
        __beginRender();
        assert.ok(state.rendered && typeof state.rendered.type === "function");
        const inner = state.rendered.type(state.rendered.props) as FakeVNode;
        assert.ok(typeof inner.type === "function");
        const tree = inner.type(inner.props);
        const composer = findOne(
          tree,
          (v) => typeof v.type === "function" && v.type.name === "Composer",
        );
        assert.ok(composer && typeof composer.type === "function");
        composer.type(composer.props);
        assert.ok(state.composerProps);
        return state.composerProps;
      };

      renderPanel();
      await Promise.resolve();
      await Promise.resolve();
      const p1 = renderPanel();
      assert.equal(typeof p1["predict"], "function");

      // 仅 settings 引用变化（未改 model / inputPrediction）：predict 引用稳定，predictResetKey 更新
      state.settings = { ...state.settings };
      const p2 = renderPanel();
      assert.equal(p2["predict"], p1["predict"], "settings 引用变化不应重建 predict");
      assert.notEqual(
        p2["predictResetKey"],
        p1["predictResetKey"],
        "settings 变化仍须更新 predictResetKey 以取消挂起预测",
      );

      // 仅 snap.version 变化（会话消息提交）：predict 引用稳定，predictResetKey 更新
      state.snap = { ...state.snap, version: 2 };
      const p3 = renderPanel();
      assert.equal(p3["predict"], p1["predict"], "snap.version 变化不应重建 predict");
      assert.notEqual(
        p3["predictResetKey"],
        p2["predictResetKey"],
        "snap.version 变化仍须更新 predictResetKey 以取消挂起预测",
      );

      // 无关重渲染：predict 与 predictResetKey 均保持稳定
      const p4 = renderPanel();
      assert.equal(p4["predict"], p1["predict"]);
      assert.equal(p4["predictResetKey"], p3["predictResetKey"]);

      // modelId 变化：predict 必须重建
      state.snap = { ...state.snap, modelId: "m2" };
      const p5 = renderPanel();
      assert.notEqual(p5["predict"], p1["predict"], "modelId 变化应重建 predict");
    } finally {
      restoreCtx();
      restoreLocation();
      restoreDocument();
    }
  });
});
