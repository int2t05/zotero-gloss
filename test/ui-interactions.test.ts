import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import * as esbuild from "esbuild";

const root = path.resolve(import.meta.dirname, "..");

interface FakeCall {
  kind: "openPage" | "openAnnotation" | "launchURL";
  args: unknown[];
}

async function loadUseLinkHandlerHarness() {
  const stubs = new Map<string, string>([
    [
      "preact/hooks",
      `
      const refSlots = [];
      const cbSlots = [];
      let refIdx = 0;
      let cbIdx = 0;
      export function __resetRender() { refIdx = 0; cbIdx = 0; }
      export function useRef(init) {
        const i = refIdx++;
        if (!refSlots[i]) refSlots[i] = { current: init };
        return refSlots[i];
      }
      export function useCallback(fn, deps) {
        const i = cbIdx++;
        const prev = cbSlots[i];
        const same = prev && deps && prev.deps &&
          deps.length === prev.deps.length &&
          deps.every((d, k) => Object.is(d, prev.deps[k]));
        if (same) return prev.fn;
        cbSlots[i] = { fn, deps };
        return fn;
      }
      export function useEffect() {}
      export function useState(init) {
        return [typeof init === "function" ? init() : init, () => {}];
      }
      `,
    ],
    [
      "./api",
      `
      export const __calls = [];
      export const clone = (x) => x;
      export const subscribe = () => () => {};
      export const getApi = () => ({
        events: {},
        getSettings: () => ({}),
        listModels: () => [],
        openPage: (...args) => __calls.push({ kind: "openPage", args }),
        openAnnotation: (...args) => __calls.push({ kind: "openAnnotation", args }),
        launchURL: (...args) => __calls.push({ kind: "launchURL", args }),
      });
      `,
    ],
  ]);

  const res = await esbuild.build({
    stdin: {
      contents: `
        import { useLinkHandler } from "./src/web/session-hooks.ts";
        import { __resetRender } from "preact/hooks";
        import { __calls } from "./api";
        export { useLinkHandler, __resetRender, __calls };
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "stub-session-hooks-test",
        setup(build) {
          build.onResolve({ filter: /^(preact\/hooks|\.\/api)$/ }, (args) => {
            if (stubs.has(args.path)) return { path: args.path, namespace: "stub" };
            return null;
          });
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
            const contents = stubs.get(args.path);
            if (contents === undefined) throw new Error(`Missing stub for ${args.path}`);
            return { contents, loader: "js" };
          });
        },
      },
    ],
  });

  const out = res.outputFiles[0];
  assert.ok(out !== undefined);
  return import(
    `data:text/javascript;base64,${Buffer.from(out.text).toString("base64")}`
  ) as Promise<{
    useLinkHandler: (paperRef: () => unknown) => (e: unknown) => void;
    __resetRender: () => void;
    __calls: FakeCall[];
  }>;
}

function makeClickEvent(href: string | null) {
  let prevented = false;
  return {
    get prevented() {
      return prevented;
    },
    preventDefault() {
      prevented = true;
    },
    target: {
      closest(selector: string) {
        if (selector !== "a" || href === null) return null;
        return {
          getAttribute: (name: string) => (name === "href" ? href : null),
        };
      },
    },
  };
}

describe("useLinkHandler", () => {
  it("keeps callback reference stable across renders and reads the latest paperRef", async () => {
    const { useLinkHandler, __resetRender, __calls } = await loadUseLinkHandlerHarness();

    const ref1 = { libraryID: 1, itemKey: "PAPER001" };
    const ref2 = { libraryID: 2, itemKey: "PAPER002" };

    __resetRender();
    const handler1 = useLinkHandler(() => ref1);

    // 模拟流式渲染传入新的闭包
    __resetRender();
    const handler2 = useLinkHandler(() => ref2);
    assert.equal(handler1, handler2);

    const pageEvent = makeClickEvent("page: 12");
    handler1(pageEvent);
    assert.equal(pageEvent.prevented, true);
    assert.deepEqual(__calls.pop(), { kind: "openPage", args: [ref2, 12] });

    const annEvent = makeClickEvent("annotation:ABCD1234");
    handler1(annEvent);
    assert.equal(annEvent.prevented, true);
    assert.deepEqual(__calls.pop(), { kind: "openAnnotation", args: [2, "ABCD1234"] });

    const urlEvent = makeClickEvent("https://example.com/paper");
    handler1(urlEvent);
    assert.equal(urlEvent.prevented, true);
    assert.deepEqual(__calls.pop(), {
      kind: "launchURL",
      args: ["https://example.com/paper"],
    });

    const plainEvent = makeClickEvent(null);
    handler1(plainEvent);
    assert.equal(plainEvent.prevented, false);
    assert.equal(__calls.length, 0);
  });
});
