import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";

test("脉络导入只接受唯一引文，合并标签，保留已有批注", async () => {
  const existing: any[] = [];
  const attachment = {
    isPDFAttachment: () => true,
    isEditable: () => true,
    getAnnotations: () => existing,
  };
  const Zotero = {
    Items: { get: () => attachment, getByLibraryAndKey: () => existing[0] },
    Prefs: {
      get: (key: string) => (key.endsWith(".readingColors") ? '{"purple":"#663399"}' : undefined),
    },
  };
  const pdfDocument = {
    getPageLabels: () => ["i"],
    getPageData: () => ({
      viewBox: [0, 0, 100, 100],
      chars: Array.from("唯一原文重复片段重复片段", (u, i) => ({ u, rect: [i, 0, i + 1, 1] })),
    }),
  };
  const reader = {
    _internalReader: { _primaryView: { _iframeWindow: { PDFViewerApplication: { pdfDocument } } } },
  };
  const { outputFiles } = buildSync({
    entryPoints: ["src/core/outline-import.ts"],
    bundle: true,
    format: "cjs",
    write: false,
  });
  const outFile = outputFiles[0];
  assert.ok(outFile !== undefined);
  const { prepareImport, saveImport } = new Function(
    "module",
    "Zotero",
    "Components",
    outFile.text + "\nreturn module.exports",
  )({}, Zotero, { utils: { cloneInto: (value: unknown) => value } });
  const anchor = { page: 1, quote: "唯一原文" };
  const outline = {
    sections: [
      {
        key: "method",
        children: [],
        anchors: [
          { ...anchor, comment: "说明工作原理" },
          { page: 1, quote: "重复片段" },
        ],
      },
      {
        key: "results",
        summary: "比较结果",
        children: [],
        anchors: [anchor, { ...anchor, figure: "Fig. 1" }],
      },
    ],
  };
  const plan = await prepareImport(reader, outline);
  assert.deepEqual([plan.items.length, plan.merged, plan.skipped], [1, 1, 2]);
  assert.deepEqual(plan.items[0].tags, ["脉络", "方法与机制", "证据与结果"]);
  assert.equal(plan.items[0].color, "#663399");
  assert.equal(plan.items[0].comment, "说明工作原理\n比较结果");
  existing.push({
    annotationType: "highlight",
    annotationPosition: JSON.stringify({ pageIndex: 0, rects: [[0, 0, 4, 1]] }),
  });
  const retry = await prepareImport(reader, outline);
  assert.deepEqual([retry.items.length, retry.existing], [0, 2]);
  let saved = 0;
  Object.assign(existing[0], {
    key: "OLD",
    annotationComment: "",
    isEditable: () => true,
    getTags: () => [{ tag: "脉络" }],
    saveTx: async () => saved++,
  });
  const fill = await prepareImport(reader, outline);
  assert.equal(fill.updates, 1);
  existing[0].annotationComment = "手写心得";
  assert.equal(await saveImport(fill), 1);
  assert.equal(existing[0].annotationComment, "手写心得");
  existing[0].annotationComment = "";
  assert.equal(await saveImport(fill), 0);
  assert.equal(saved, 1);
  assert.match(existing[0].annotationComment, /说明工作原理/);
  assert.equal((await prepareImport(reader, outline)).items.length, 0);
});
