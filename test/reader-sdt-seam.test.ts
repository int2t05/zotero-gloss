import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bundleAndImport } from "./helpers/stub-bundle.ts";

interface ReaderUtilsModule {
  getPrimaryView: (reader: unknown) => unknown;
  getViewerWindow: (reader: unknown) => unknown;
  getPageData: (reader: unknown, pageIndex: number) => Promise<{ viewBox: number[] }>;
}

interface PaperModule {
  getPaperText: (att: unknown) => Promise<{ totalPages: number; source: string }>;
}

interface RegionSelectModule {
  selectRegion: (reader: unknown, opts: unknown) => Promise<unknown>;
}

function setGlobal(key: string, value: unknown): () => void {
  const existed = Object.hasOwn(globalThis, key);
  const prev: unknown = Reflect.get(globalThis, key);
  Reflect.set(globalThis, key, value);
  return () => {
    if (existed) Reflect.set(globalThis, key, prev);
    else Reflect.deleteProperty(globalThis, key);
  };
}

/** 通过 esbuild 内存打包真实模块，仅 stub 外部依赖以验证 Reader/SDT seam 契约。 */
async function loadBundledModule<T>(
  entryRel: string,
  stubs: Record<string, string> = {},
): Promise<T> {
  return bundleAndImport(entryRel, new Map(Object.entries(stubs)), {
    loader: "ts",
    filter: /^\.\.?\/.+/,
  }) as Promise<T>;
}

describe("reader-utils seam", () => {
  it("unwraps Xray wrappers via getPrimaryView / getViewerWindow and handles missing nodes", async () => {
    const mod = await loadBundledModule<ReaderUtilsModule>("src/core/platform/reader-utils.ts");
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
    const mod = await loadBundledModule<ReaderUtilsModule>("src/core/platform/reader-utils.ts");
    const restoreComponents = setGlobal("Components", { utils: { cloneInto: <T>(x: T) => x } });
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
      restoreComponents();
    }
  });
});

describe("paper.getPaperText inflight deduplication", () => {
  it("merges concurrent fetches and clears inflight entry after failure", async () => {
    const mod = await loadBundledModule<PaperModule>("src/core/pdf/paper.ts");
    let calls = 0;
    let rejectFirst!: (err: Error) => void;
    const restoreZotero = setGlobal("Zotero", {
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
    });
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
      restoreZotero();
    }
  });
});

describe("region-select PDF-only guard", () => {
  it("rejects region selection when reader is in Zotero reading mode", async () => {
    const mod = await loadBundledModule<RegionSelectModule>("src/core/selection/region-select.ts", {
      "../platform/reader-utils": `
        export const getSdtView = () => ({});
        export const getPdfApp = async () => { throw new Error("should not call getPdfApp"); };
        export const getPrimaryView = () => null;
        export const waive = (x) => x;
      `,
      "../platform/ui/dom": `export const h = () => { throw new Error("should not create overlay"); };`,
    });

    await assert.rejects(
      () => mod.selectRegion({}, {}),
      /框选提问仅支持 PDF 原版视图，请先切回 PDF 视图/,
    );
  });
});
