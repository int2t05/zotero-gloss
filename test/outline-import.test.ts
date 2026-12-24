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
    version: 1,
    kind: "research",
    oneLine: "测试摘要",
    relations: [],
    model: "test",
    created: 0,
    sections: [
      {
        id: "sec:method",
        key: "method",
        title: "本文方法",
        summary: "方法摘要",
        sectionRef: "III.A",
        evidenceType: "作者原文",
        children: [],
        anchors: [
          { ...anchor, comment: "说明工作原理" },
          { page: 1, quote: "重复片段" },
        ],
      },
      {
        id: "sec:results",
        key: "results",
        title: "数据结果",
        summary: "比较结果",
        evidenceType: "实验事实",
        children: [],
        anchors: [anchor, { ...anchor, figure: "Fig. 1" }],
      },
    ],
  };
  const plan = await prepareImport(reader, outline);
  assert.deepEqual([plan.items.length, plan.merged, plan.skipped], [1, 1, 2]);
  assert.deepEqual(plan.items[0].tags, ["III.A", "作者原文", "AI辅助", "数据结果", "实验事实"]);
  assert.equal(plan.items[0].tags.includes("脉络"), false);
  assert.equal(plan.items[0].tags.includes("方法与机制"), false);
  assert.equal(plan.items[0].tags.includes("证据与结果"), false);
  assert.equal(plan.items[0].color, "#663399");
  assert.equal(plan.items[0].comment, "说明工作原理\n比较结果");

  // 无 tags 的历史批注跳过不覆盖
  existing.push({
    annotationType: "highlight",
    annotationPosition: JSON.stringify({ pageIndex: 0, rects: [[0, 0, 4, 1]] }),
  });
  const retry = await prepareImport(reader, outline);
  assert.deepEqual([retry.items.length, retry.existing], [0, 2]);

  // 仅含旧「脉络」标签（无 AI辅助）的批注不得覆盖
  Object.assign(existing[0], {
    key: "LEGACY",
    annotationComment: "",
    isEditable: () => true,
    annotationIsExternal: false,
    getTags: () => [{ tag: "脉络" }],
    saveTx: async () => {
      throw new Error("should not overwrite legacy tag");
    },
  });
  const legacySkip = await prepareImport(reader, outline);
  assert.deepEqual([legacySkip.items.length, legacySkip.updates, legacySkip.existing], [0, 0, 2]);

  // 含 AI辅助 但外部只读或不可编辑的批注不得覆盖
  Object.assign(existing[0], {
    getTags: () => [{ tag: "AI辅助" }],
    annotationIsExternal: true,
    isEditable: () => true,
  });
  const externalSkip = await prepareImport(reader, outline);
  assert.deepEqual([externalSkip.items.length, externalSkip.updates], [0, 0]);

  Object.assign(existing[0], {
    annotationIsExternal: false,
    isEditable: () => false,
  });
  const readonlySkip = await prepareImport(reader, outline);
  assert.deepEqual([readonlySkip.items.length, readonlySkip.updates], [0, 0]);

  // 含 AI辅助 且可编辑且评论为空时，允许回填评论；回填前若用户已写评论则保留
  let saved = 0;
  Object.assign(existing[0], {
    key: "OLD",
    annotationComment: "",
    annotationIsExternal: false,
    isEditable: () => true,
    getTags: () => [{ tag: "AI辅助" }],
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

test("脉络导入读取用户配置的 annotationTag，空白时回退 AI辅助", async () => {
  const existing: any[] = [];
  const attachment = {
    isPDFAttachment: () => true,
    isEditable: () => true,
    getAnnotations: () => existing,
  };
  let configuredTag = "#自定义AI ";
  const Zotero = {
    Items: { get: () => attachment, getByLibraryAndKey: () => existing[0] },
    Prefs: {
      get: (key: string) => (key.endsWith(".annotationTag") ? configuredTag : undefined),
    },
  };
  const pdfDocument = {
    getPageLabels: () => ["1"],
    getPageData: () => ({
      viewBox: [0, 0, 100, 100],
      chars: Array.from("唯一原文", (u, i) => ({ u, rect: [i, 0, i + 1, 1] })),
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
  const { prepareImport } = new Function(
    "module",
    "Zotero",
    "Components",
    outFile.text + "\nreturn module.exports",
  )({}, Zotero, { utils: { cloneInto: (value: unknown) => value } });
  const outline = {
    version: 1,
    kind: "research",
    oneLine: "测试摘要",
    relations: [],
    model: "test",
    created: 0,
    sections: [
      {
        id: "sec:method",
        key: "method",
        title: "本文方法",
        summary: "方法摘要",
        children: [],
        anchors: [{ page: 1, quote: "唯一原文", comment: "说明" }],
      },
    ],
  };

  const customPlan = await prepareImport(reader, outline);
  assert.deepEqual(customPlan.items[0].tags, ["本文方法", "自定义AI"]);

  // 已有仅含旧 AI辅助 标签的批注，在用户改用 自定义AI 后视为非同源 AI 批注跳过
  existing.push({
    key: "OLD",
    annotationType: "highlight",
    annotationPosition: JSON.stringify({ pageIndex: 0, rects: [[0, 0, 4, 1]] }),
    annotationComment: "",
    annotationIsExternal: false,
    isEditable: () => true,
    getTags: () => [{ tag: "AI辅助" }],
  });
  const skipOld = await prepareImport(reader, outline);
  assert.deepEqual([skipOld.items.length, skipOld.updates, skipOld.existing], [0, 0, 1]);

  // 空白配置回退默认 AI辅助
  configuredTag = "   ";
  const fallbackPlan = await prepareImport(reader, outline);
  assert.equal(fallbackPlan.updates, 1);
  assert.deepEqual(fallbackPlan.items[0].tags, ["本文方法", "AI辅助"]);
});
