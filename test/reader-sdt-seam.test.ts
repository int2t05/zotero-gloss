import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import * as esbuild from "esbuild";

const root = path.resolve(import.meta.dirname, "..");

/** 通过 esbuild 内存打包真实模块，仅 stub 外部依赖以验证 Reader/SDT seam 契约。 */
async function loadBundledModule<T = any>(
  entryRel: string,
  stubs: Record<string, string> = {},
): Promise<T> {
  const stubMap = new Map(Object.entries(stubs));
  const res = await esbuild.build({
    entryPoints: [path.join(root, entryRel)],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "stub-deps",
        setup(build) {
          build.onResolve({ filter: /^\.\.?\/.+/ }, (args) => {
            if (stubMap.has(args.path)) return { path: args.path, namespace: "stub" };
            return null;
          });
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubMap.get(args.path) ?? "",
            loader: "ts",
          }));
        },
      },
    ],
  });
  const first = res.outputFiles[0];
  assert.ok(first !== undefined);
  const code = first.text;
  return import(
    `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
  ) as Promise<T>;
}

describe("reader-utils seam", () => {
  it("unwraps Xray wrappers via getPrimaryView / getViewerWindow and handles missing nodes", async () => {
    const mod = await loadBundledModule("src/core/reader-utils.ts");
    const realWin = { PDFViewerApplication: { pdfDocument: { numPages: 5 } } };
    const realView = { _iframeWindow: { wrappedJSObject: realWin } };
    const reader = {
      _internalReader: { wrappedJSObject: { _primaryView: { wrappedJSObject: realView } } },
    };

    assert.equal(mod.getPrimaryView(reader), realView);
    assert.equal(mod.getViewerWindow(reader), realWin);
    assert.equal(mod.getPrimaryView(null), null);
    assert.equal(mod.getViewerWindow({}), null);
  });

  it("deduplicates concurrent getPageData calls and clears inflight entry after failure", async () => {
    const mod = await loadBundledModule("src/core/reader-utils.ts");
    const prevComponents = (globalThis as any).Components;
    (globalThis as any).Components = { utils: { cloneInto: (x: any) => x } };
    try {
      let calls = 0;
      let rejectFirst!: (err: Error) => void;
      const doc = {
        getPageData: () => {
          calls++;
          if (calls === 1) {
            return new Promise((_, reject) => {
              rejectFirst = reject;
            });
          }
          return Promise.resolve({ chars: [{ c: "A" }], viewBox: [0, 0, 100, 200] });
        },
      };
      const viewerWin = { PDFViewerApplication: { pdfDocument: doc } };
      const reader = { _internalReader: { _primaryView: { _iframeWindow: viewerWin } } };

      const p1 = mod.getPageData(reader, 0);
      const p2 = mod.getPageData(reader, 0);
      // 等待两个并发调用都进入 getPdfApp 之后的 getPageData
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(calls, 1, "并发请求应合并为一次 getPageData 调用");

      rejectFirst(new Error("boom"));
      await assert.rejects(p1, /boom/);
      await assert.rejects(p2, /boom/);

      // 失败后应清理 in-flight，允许下次重试成功
      const retried = await mod.getPageData(reader, 0);
      assert.equal(calls, 2);
      assert.deepEqual(retried.viewBox, [0, 0, 100, 200]);

      // 成功后应命中缓存
      const cached = await mod.getPageData(reader, 0);
      assert.equal(calls, 2);
      assert.deepEqual(cached, retried);
    } finally {
      (globalThis as any).Components = prevComponents;
    }
  });
});

describe("paper.getPaperText inflight deduplication", () => {
  it("merges concurrent fetches and clears inflight entry after failure", async () => {
    const mod = await loadBundledModule("src/core/paper.ts");
    const prevZotero = (globalThis as any).Zotero;
    let calls = 0;
    let rejectFirst!: (err: Error) => void;
    (globalThis as any).Zotero = {
      PDFWorker: {
        getFullText: () => {
          calls++;
          if (calls === 1) {
            return new Promise((_, reject) => {
              rejectFirst = reject;
            });
          }
          return Promise.resolve({ text: "Page 1 content\fPage 2 content", totalPages: 2 });
        },
      },
      logError: () => {},
    };
    try {
      const att = {
        id: 42,
        isAttachment: () => true,
        isPDFAttachment: () => true,
      };
      const p1 = mod.getPaperText(att);
      const p2 = mod.getPaperText(att);
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(calls, 1, "并发调用应共享同一个 getFullText promise");

      rejectFirst(new Error("pdf worker failed"));
      await assert.rejects(p1, /pdf worker failed/);
      await assert.rejects(p2, /pdf worker failed/);

      const retried = await mod.getPaperText(att);
      assert.equal(calls, 2);
      assert.equal(retried.totalPages, 2);
      assert.equal(retried.source, "pdf");

      const cached = await mod.getPaperText(att);
      assert.equal(calls, 2);
      assert.equal(cached.totalPages, 2);
    } finally {
      (globalThis as any).Zotero = prevZotero;
    }
  });
});

describe("sdt-formulas source registry", () => {
  it("prioritizes registered formula source and falls back to native data-ref-path", async () => {
    const mod = await loadBundledModule("src/core/ui/sdt-formulas.ts", {
      "../vision": `export const renderRegion = async () => { throw new Error("not used"); };`,
      "../reader-utils": `export const getPrimaryView = () => null; export const waive = (x) => x;`,
    });

    const structure = {
      content: [{ anchor: { pageRects: [[2, 10, 20, 110, 80]] } }],
    };

    const nativeEl = {
      getAttribute: (name: string) => (name === "data-ref-path" ? "0" : null),
    } as unknown as Element;

    const nativeSource = mod.resolveSdtSource(nativeEl, structure);
    assert.deepEqual(nativeSource, { pageIndex: 2, rect: [10, 20, 110, 80] });

    const formulaEl = {
      getAttribute: (name: string) => (name === "data-ref-path" ? "0" : null),
    } as unknown as Element;
    mod.registerFormulaSource(formulaEl, { pageIndex: 4, rect: [1, 2, 3, 4] });
    assert.deepEqual(mod.resolveSdtSource(formulaEl, structure), {
      pageIndex: 4,
      rect: [1, 2, 3, 4],
    });
    assert.deepEqual(mod.resolveSdtSource(formulaEl), { pageIndex: 4, rect: [1, 2, 3, 4] });

    // 未注册且无 structure 时返回 null
    assert.equal(mod.resolveSdtSource(nativeEl), null);
    assert.equal(mod.resolveSdtSource(null, structure, "0")?.pageIndex, 2);
    assert.equal(mod.resolveSdtSource(null, structure, ""), null);
  });

  it("resolves enclosing gloss-formula figure via resolveFormulaFigure", async () => {
    const mod = await loadBundledModule("src/core/ui/sdt-formulas.ts", {
      "../vision": `export const renderRegion = async () => { throw new Error("not used"); };`,
      "../reader-utils": `export const getPrimaryView = () => null; export const waive = (x) => x;`,
    });

    const figure = { tagName: "FIGURE" } as unknown as HTMLElement;
    const button = { parentElement: figure };
    const doc = {
      getElementById: (id: string) => (id === "gloss-formula-12" ? button : null),
    };
    const replacedBlock = {
      ownerDocument: doc,
      closest: (sel: string) =>
        sel === "[data-gloss-replaced]"
          ? { getAttribute: (n: string) => (n === "data-gloss-part" ? "12" : null) }
          : null,
    } as unknown as Element;

    assert.equal(mod.resolveFormulaFigure(replacedBlock), figure);
    assert.equal(
      mod.resolveFormulaFigure({ ownerDocument: doc, closest: () => null } as unknown as Element),
      null,
    );
  });
});
