import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import * as esbuild from "esbuild";
import {
  assertEditablePaperAnnotation,
  checkAnnotationSemantics,
  findOverlappingAnnotations,
  formatAnnotationSummaryHeader,
  formatOverlapWarning,
  formatSemanticWarning,
  parseAnnotationViewport,
  parsePositionRects,
  rectsOverlap,
  summarizeAnnotations,
} from "../src/core/tools/annotation-guard.ts";

const root = path.resolve(import.meta.dirname, "..");

function makeAnnotation(overrides: Record<string, unknown> = {}) {
  return {
    deleted: false,
    annotationIsExternal: false,
    parentID: 10,
    parentItem: { parentID: 100 },
    isAnnotation: () => true,
    isEditable: () => true,
    ...overrides,
  };
}

describe("assertEditablePaperAnnotation", () => {
  it("allows editable annotation belonging to the current paper or attachment", () => {
    assert.doesNotThrow(() =>
      assertEditablePaperAnnotation(
        makeAnnotation(),
        { id: 100, isAttachment: () => false },
        "删除",
      ),
    );
    assert.doesNotThrow(() =>
      assertEditablePaperAnnotation(makeAnnotation(), { id: 10, isAttachment: () => true }, "修改"),
    );
  });

  it("rejects missing, non-annotation, deleted, external, read-only, and cross-paper annotations", () => {
    const paper = { id: 100, isAttachment: () => false };
    const attachment = { id: 10, isAttachment: () => true };

    assert.throws(
      () => assertEditablePaperAnnotation(null, paper, "删除"),
      /仅可删除当前论文的可编辑批注/,
    );
    assert.throws(
      () => assertEditablePaperAnnotation(undefined, paper, "修改"),
      /仅可修改当前论文的可编辑批注/,
    );
    assert.throws(
      () =>
        assertEditablePaperAnnotation(makeAnnotation({ isAnnotation: () => false }), paper, "删除"),
      /仅可删除当前论文的可编辑批注/,
    );
    assert.throws(
      () => assertEditablePaperAnnotation(makeAnnotation({ deleted: true }), paper, "删除"),
      /仅可删除当前论文的可编辑批注/,
    );
    assert.throws(
      () =>
        assertEditablePaperAnnotation(
          makeAnnotation({ annotationIsExternal: true }),
          paper,
          "删除",
        ),
      /仅可删除当前论文的可编辑批注/,
    );
    assert.throws(
      () =>
        assertEditablePaperAnnotation(makeAnnotation({ isEditable: () => false }), paper, "删除"),
      /仅可删除当前论文的可编辑批注/,
    );
    assert.throws(
      () =>
        assertEditablePaperAnnotation(
          makeAnnotation({ parentItem: { parentID: 999 } }),
          paper,
          "删除",
        ),
      /仅可删除当前论文的可编辑批注/,
    );
    assert.throws(
      () => assertEditablePaperAnnotation(makeAnnotation({ parentID: 999 }), attachment, "修改"),
      /仅可修改当前论文的可编辑批注/,
    );
  });
});

describe("parseAnnotationViewport", () => {
  const paper = { id: 100, key: "PAPER1", isAttachment: () => false };
  const attachment = { id: 10, key: "ATT1", isAttachment: () => true };

  function makeViewAnnotation(overrides: Record<string, unknown> = {}) {
    return {
      deleted: false,
      annotationPosition: JSON.stringify({ pageIndex: 2, rects: [[1, 2, 3, 4]] }),
      parentItem: {
        id: 10,
        deleted: false,
        parentID: 100,
        parentItem: { key: "PAPER1" },
        isPDFAttachment: () => true,
      },
      isAnnotation: () => true,
      ...overrides,
    };
  }

  it("parses valid viewport for current paper or matching attachment", () => {
    const r1 = parseAnnotationViewport(makeViewAnnotation(), paper, "ANN1");
    assert.equal(r1.pageIndex, 2);
    assert.deepEqual(r1.rect, [1, 2, 3, 4]);
    assert.equal(r1.attachment.id, 10);

    const r2 = parseAnnotationViewport(
      makeViewAnnotation({ annotationPosition: JSON.stringify({ pageIndex: 0 }) }),
      attachment,
      "ANN2",
    );
    assert.equal(r2.pageIndex, 0);
    assert.equal(r2.rect, null);
  });

  it("rejects missing, deleted, non-annotation, cross-paper, and detached annotations", () => {
    assert.throws(() => parseAnnotationViewport(null, paper, "ANN_X"), /找不到批注 ANN_X/);
    assert.throws(
      () => parseAnnotationViewport(makeViewAnnotation({ deleted: true }), paper, "ANN_D"),
      /找不到批注 ANN_D/,
    );
    assert.throws(
      () =>
        parseAnnotationViewport(makeViewAnnotation({ isAnnotation: () => false }), paper, "ANN_N"),
      /找不到批注 ANN_N/,
    );
    assert.throws(
      () =>
        parseAnnotationViewport(
          makeViewAnnotation({ parentItem: { id: 10, deleted: true, parentID: 100 } }),
          paper,
          "ANN_AD",
        ),
      /所属附件不存在或已删除/,
    );
    assert.throws(
      () =>
        parseAnnotationViewport(
          makeViewAnnotation({
            parentItem: { id: 99, deleted: false, parentID: 999, parentItem: { key: "OTHER" } },
          }),
          paper,
          "ANN_O",
        ),
      /不属于当前论文/,
    );
    assert.throws(
      () =>
        parseAnnotationViewport(
          makeViewAnnotation({
            parentItem: { id: 99, deleted: false, parentID: 100, parentItem: { key: "PAPER1" } },
          }),
          attachment,
          "ANN_ATT",
        ),
      /不属于当前论文/,
    );
  });

  it("returns readable Chinese errors on invalid JSON or missing pageIndex", () => {
    assert.throws(
      () =>
        parseAnnotationViewport(
          makeViewAnnotation({ annotationPosition: "{broken" }),
          paper,
          "ANN_BAD",
        ),
      /位置信息无效，无法解析/,
    );
    assert.throws(
      () =>
        parseAnnotationViewport(
          makeViewAnnotation({ annotationPosition: JSON.stringify({ pageIndex: -1 }) }),
          paper,
          "ANN_NEG",
        ),
      /缺少有效页码/,
    );
    assert.throws(
      () =>
        parseAnnotationViewport(
          makeViewAnnotation({ annotationPosition: JSON.stringify({}) }),
          paper,
          "ANN_MISS",
        ),
      /缺少有效页码/,
    );
  });
});

describe("overlap detection helpers", () => {
  it("parses valid position rects and rejects malformed input", () => {
    assert.deepEqual(
      parsePositionRects(JSON.stringify({ pageIndex: 1, rects: [[10, 20, 50, 40]] })),
      {
        pageIndex: 1,
        rects: [[10, 20, 50, 40]],
      },
    );
    assert.deepEqual(parsePositionRects({ pageIndex: 0, rects: [[50, 40, 10, 20]] }), {
      pageIndex: 0,
      rects: [[10, 20, 50, 40]],
    });
    assert.equal(parsePositionRects("{broken"), null);
    assert.equal(
      parsePositionRects(JSON.stringify({ pageIndex: -1, rects: [[1, 2, 3, 4]] })),
      null,
    );
    assert.equal(parsePositionRects(JSON.stringify({ pageIndex: 0, rects: [] })), null);
    assert.equal(parsePositionRects(null), null);
    assert.equal(parsePositionRects(undefined), null);
  });

  it("detects strict axis-aligned rectangle overlap", () => {
    assert.equal(rectsOverlap([10, 10, 50, 30], [40, 20, 80, 40]), true);
    assert.equal(rectsOverlap([10, 10, 50, 30], [50, 10, 90, 30]), false);
    assert.equal(rectsOverlap([10, 10, 50, 30], [60, 40, 90, 60]), false);
  });

  it("finds only non-deleted same-page overlapping annotations and skips malformed positions", () => {
    const existing = [
      {
        key: "OVERLAP1",
        deleted: false,
        annotationText: "A".repeat(120),
        annotationPageLabel: "iv",
        annotationPosition: JSON.stringify({ pageIndex: 2, rects: [[10, 10, 60, 25]] }),
        isAnnotation: () => true,
      },
      {
        key: "SAME_SKIP",
        deleted: false,
        annotationText: "self",
        annotationPageLabel: "iv",
        annotationPosition: JSON.stringify({ pageIndex: 2, rects: [[10, 10, 60, 25]] }),
        isAnnotation: () => true,
      },
      {
        key: "DIFF_PAGE",
        deleted: false,
        annotationText: "other page",
        annotationPageLabel: "v",
        annotationPosition: JSON.stringify({ pageIndex: 3, rects: [[10, 10, 60, 25]] }),
        isAnnotation: () => true,
      },
      {
        key: "DELETED",
        deleted: true,
        annotationText: "deleted",
        annotationPageLabel: "iv",
        annotationPosition: JSON.stringify({ pageIndex: 2, rects: [[10, 10, 60, 25]] }),
        isAnnotation: () => true,
      },
      {
        key: "NON_OVERLAP",
        deleted: false,
        annotationText: "below",
        annotationPageLabel: "iv",
        annotationPosition: JSON.stringify({ pageIndex: 2, rects: [[10, 40, 60, 55]] }),
        isAnnotation: () => true,
      },
      {
        key: "MALFORMED",
        deleted: false,
        annotationText: "bad json",
        annotationPageLabel: "iv",
        annotationPosition: "{bad",
        isAnnotation: () => true,
      },
      {
        key: "NOT_ANN",
        deleted: false,
        annotationText: "note",
        annotationPageLabel: "iv",
        annotationPosition: JSON.stringify({ pageIndex: 2, rects: [[10, 10, 60, 25]] }),
        isAnnotation: () => false,
      },
    ];

    const hits = findOverlappingAnnotations(
      { pageIndex: 2, rects: [[20, 12, 80, 22]] },
      existing,
      "SAME_SKIP",
    );
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.key, "OVERLAP1");
    assert.equal(hits[0]?.pageLabel, "iv");
    assert.ok((hits[0]?.text.length ?? 0) <= 81);
  });

  it("formats clear overlap warnings for create and delete contexts", () => {
    assert.equal(formatOverlapWarning([], "create"), "");
    assert.equal(formatOverlapWarning([], "delete"), "");

    const overlaps = [{ key: "ABCD1234", pageLabel: "3", text: "exact quote" }];
    const createMsg = formatOverlapWarning(overlaps, "create");
    assert.match(createMsg, /ABCD1234/);
    assert.match(createMsg, /重叠/);

    const deleteMsg = formatOverlapWarning(overlaps, "delete");
    assert.match(deleteMsg, /ABCD1234/);
    assert.match(deleteMsg, /同页/);
    assert.match(deleteMsg, /重叠/);
  });
});

function makePageChars(text: string, y = 100) {
  return [...text].map((ch, idx) => ({
    u: ch,
    rect: [10 + idx * 5, y, 15 + idx * 5, y + 12],
    spaceAfter: false,
    lineBreakAfter: idx === text.length - 1,
  }));
}

async function loadAnnotateHarness(
  pages: string[],
  pageLabels: string[],
  existingAnnotations: Record<string, unknown>[],
  saved: Record<string, unknown>[],
) {
  const stubs = new Map<string, string>([
    [
      "./config",
      `export const getSettings = () => ({ annotationColor: "#a28ae5", annotationTag: "AI辅助", readingColors: "{}" });`,
    ],
    [
      "./paper",
      `
      export const getMainAttachment = async (item) => item;
      export const resolveAnnotation = (key) => globalThis.__testAnns.find((a) => a.key === key) || null;
      `,
    ],
    [
      "./reader-utils",
      `
      export const ensureReader = async () => ({ id: 1 });
      export const getPageCount = async () => globalThis.__testPages.length;
      export const getPageData = async (_reader, pageIndex) => ({
        chars: globalThis.__testPages[pageIndex] || [],
        viewBox: [0, 0, 600, 800],
      });
      export const getPageLabel = async (_reader, pageIndex) => globalThis.__testLabels[pageIndex] || String(pageIndex + 1);
      export const getCurrentPageIndex = () => 0;
      `,
    ],
  ]);

  const res = await esbuild.build({
    stdin: {
      contents: `export * from "./src/core/annotate.ts";`,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "stub-annotate-test",
        setup(build) {
          build.onResolve({ filter: /^\.\/(config|paper|reader-utils)$/ }, (args) => {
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

  const g = globalThis as Record<string, unknown>;
  g["__testPages"] = pages.map((p) => makePageChars(p));
  g["__testLabels"] = pageLabels;
  g["__testAnns"] = existingAnnotations;
  g["Zotero"] = {
    DataObjectUtilities: { generateKey: () => "NEWKEY01" },
    Annotations: {
      saveFromJSON: async (_att: unknown, json: Record<string, unknown>) => {
        saved.push(json);
      },
    },
  };

  return import(
    `data:text/javascript;base64,${Buffer.from(out.text).toString("base64")}`
  ) as Promise<{
    createHighlight: (
      item: unknown,
      opts: {
        quote: string;
        page?: number;
        comment?: string;
        color?: string;
        type?: "highlight" | "underline";
        tags?: string[];
      },
    ) => Promise<{
      key: string;
      pageLabel: string;
      pageIndex: number;
      pageCount: number;
      totalCount: number;
      text: string;
      overlaps?: { key: string; pageLabel: string; text: string }[];
    }>;
    createNoteAnnotation?: unknown;
    deleteAnnotation: (
      libraryID: number,
      key: string,
    ) => Promise<{
      key: string;
      pageLabel: string;
      text: string;
      overlaps: { key: string; pageLabel: string; text: string }[];
    }>;
  }>;
}

describe("annotate explicit page guard and overlap reporting", () => {
  it("refuses silent cross-page drift when explicit page misses and lists candidate pages", async () => {
    const saved: Record<string, unknown>[] = [];
    const mod = await loadAnnotateHarness(
      ["alpha beta gamma", "unique target phrase", "another unique target phrase"],
      ["1", "2", "3"],
      [],
      saved,
    );
    const att = { id: 10, isPDFAttachment: () => true, getAnnotations: () => [] };

    await assert.rejects(
      () => mod.createHighlight(att, { quote: "unique target phrase", page: 1 }),
      (err: Error) => {
        assert.match(err.message, /第 1 页/);
        assert.match(err.message, /2/);
        assert.match(err.message, /3/);
        return true;
      },
    );
    assert.equal(saved.length, 0);
    assert.equal(mod.createNoteAnnotation, undefined, "createNoteAnnotation must be removed");
  });

  it("throws out-of-range error for invalid explicit page and reports missing quote when no candidates exist", async () => {
    const saved: Record<string, unknown>[] = [];
    const mod = await loadAnnotateHarness(["hello world"], ["1"], [], saved);
    const att = { id: 10, isPDFAttachment: () => true, getAnnotations: () => [] };

    await assert.rejects(
      () => mod.createHighlight(att, { quote: "hello world", page: 5 }),
      /超出范围/,
    );
    await assert.rejects(
      () => mod.createHighlight(att, { quote: "nonexistent phrase", page: 1 }),
      /第 1 页.*未找到/,
    );
    assert.equal(saved.length, 0);
  });

  it("returns overlapping annotation summaries when creating a highlight on an occupied region", async () => {
    const saved: Record<string, unknown>[] = [];
    const existing = [
      {
        key: "EXIST001",
        deleted: false,
        annotationText: "hello world",
        annotationPageLabel: "1",
        annotationPosition: JSON.stringify({ pageIndex: 0, rects: [[10, 100, 65, 112]] }),
        isAnnotation: () => true,
      },
    ];
    const mod = await loadAnnotateHarness(["hello world"], ["1"], existing, saved);
    const att = { id: 10, isPDFAttachment: () => true, getAnnotations: () => existing };

    const r = await mod.createHighlight(att, { quote: "hello world", page: 1 });
    assert.equal(r.pageLabel, "1");
    assert.equal(r.pageIndex, 0);
    assert.equal(r.pageCount, 2);
    assert.equal(r.totalCount, 2);
    assert.equal(r.overlaps?.length, 1);
    assert.equal(r.overlaps?.[0]?.key, "EXIST001");
    assert.equal(saved.length, 1);
  });

  it("reports non-deleted density counts and writes orthogonal tags without color synonyms or 脉络", async () => {
    const saved: Record<string, unknown>[] = [];
    const existing = [
      {
        key: "P1ALIVE",
        deleted: false,
        annotationPosition: JSON.stringify({ pageIndex: 0, rects: [[1, 1, 5, 5]] }),
        isAnnotation: () => true,
      },
      {
        key: "P1DEAD",
        deleted: true,
        annotationPosition: JSON.stringify({ pageIndex: 0, rects: [[1, 1, 5, 5]] }),
        isAnnotation: () => true,
      },
      {
        key: "P2ALIVE",
        deleted: false,
        annotationPosition: JSON.stringify({ pageIndex: 1, rects: [[1, 1, 5, 5]] }),
        isAnnotation: () => true,
      },
    ];
    const mod = await loadAnnotateHarness(
      ["first page quote", "second page quote"],
      ["i", "1"],
      existing,
      saved,
    );
    const att = { id: 10, isPDFAttachment: () => true, getAnnotations: () => existing };

    const r = await mod.createHighlight(att, {
      quote: "first page quote",
      page: 1,
      color: "yellow",
      tags: [" #实验事实 ", "#方法", "实验事实"],
    });
    assert.equal(r.pageIndex, 0);
    assert.equal(r.pageLabel, "i");
    assert.equal(r.pageCount, 2);
    assert.equal(r.totalCount, 3);
    assert.equal(saved.length, 1);
    const first = saved[0];
    assert.ok(first);
    const tags = (first["tags"] as { name: string }[]).map((t) => t.name);
    assert.deepEqual(tags, ["实验事实", "方法", "AI辅助"]);
    assert.equal(tags.includes("核心结论"), false);
    assert.equal(tags.includes("脉络"), false);
  });

  it("soft-deletes annotation and returns summary with remaining same-page overlaps", async () => {
    const saved: Record<string, unknown>[] = [];
    let saveTxCalled = false;
    const other = {
      key: "OTHER002",
      deleted: false,
      annotationText: "remaining highlight",
      annotationPageLabel: "2",
      annotationPosition: JSON.stringify({ pageIndex: 1, rects: [[10, 100, 60, 112]] }),
      isAnnotation: () => true,
    };
    const target = {
      key: "DEL00001",
      deleted: false,
      annotationText: "deleted highlight",
      annotationPageLabel: "2",
      annotationPosition: JSON.stringify({ pageIndex: 1, rects: [[10, 100, 60, 112]] }),
      isAnnotation: () => true,
      parentItem: { getAnnotations: () => [target, other] },
      saveTx: async () => {
        saveTxCalled = true;
      },
    };
    const mod = await loadAnnotateHarness(["p1", "p2"], ["1", "2"], [target, other], saved);

    const r = await mod.deleteAnnotation(1, "DEL00001");
    assert.equal(saveTxCalled, true);
    assert.equal(target.deleted, true);
    assert.equal(r.key, "DEL00001");
    assert.equal(r.pageLabel, "2");
    assert.equal(r.text, "deleted highlight");
    assert.equal(r.overlaps.length, 1);
    assert.equal(r.overlaps[0]?.key, "OTHER002");
  });
});

async function loadResolveAnnotationEvent() {
  const stubs = new Map<string, string>([
    [
      "preact/hooks",
      `
      export function useCallback(fn) { return fn; }
      export function useEffect() {}
      export function useRef(v) { return { current: v }; }
      export function useState(v) { return [v, () => {}]; }
      `,
    ],
    [
      "./api",
      `
      export const clone = (x) => x;
      export const subscribe = () => () => {};
      export const getApi = () => ({ events: {}, getSettings: () => ({}), listModels: () => [] });
      `,
    ],
  ]);
  const res = await esbuild.build({
    stdin: {
      contents: `export { resolveAnnotationEvent } from "./src/web/session-hooks.ts";`,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "stub-resolve-annotation-event",
        setup(build) {
          build.onResolve({ filter: /^(preact\/hooks|\.\/api)$/ }, (args) =>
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
  const out = res.outputFiles[0];
  assert.ok(out !== undefined);
  return import(
    `data:text/javascript;base64,${Buffer.from(out.text).toString("base64")}`
  ) as Promise<{
    resolveAnnotationEvent: (
      e: { type?: string; libraryID?: number; itemKey?: string; key?: string; page?: string },
      paper: { libraryID: number; itemKey: string } | null | undefined,
    ) => { refreshAnnotations: true; toast: string; viewKey?: string } | null;
  }>;
}

describe("resolveAnnotationEvent live refresh contract", () => {
  it("maps matching created, updated, and deleted events to refresh and toast feedback", async () => {
    const { resolveAnnotationEvent } = await loadResolveAnnotationEvent();
    const paper = { libraryID: 1, itemKey: "PAPER001" };

    assert.deepEqual(
      resolveAnnotationEvent(
        { type: "annotation-created", libraryID: 1, itemKey: "PAPER001", key: "ANN1", page: "3" },
        paper,
      ),
      { refreshAnnotations: true, toast: "已创建批注（第 3 页）", viewKey: "ANN1" },
    );
    assert.deepEqual(
      resolveAnnotationEvent(
        { type: "annotation-updated", libraryID: 1, itemKey: "PAPER001", key: "ANN1" },
        paper,
      ),
      { refreshAnnotations: true, toast: "已更新批注评论", viewKey: "ANN1" },
    );
    assert.deepEqual(
      resolveAnnotationEvent(
        { type: "annotation-deleted", libraryID: 1, itemKey: "PAPER001", key: "ANN1", page: "3" },
        paper,
      ),
      { refreshAnnotations: true, toast: "已删除第 3 页批注（移入回收站）" },
    );
    assert.deepEqual(
      resolveAnnotationEvent(
        { type: "annotation-deleted", libraryID: 1, itemKey: "PAPER001", key: "ANN1" },
        paper,
      ),
      { refreshAnnotations: true, toast: "已删除批注（移入回收站）" },
    );
  });

  it("ignores non-matching paper, missing paper, and unrelated events", async () => {
    const { resolveAnnotationEvent } = await loadResolveAnnotationEvent();
    const paper = { libraryID: 1, itemKey: "PAPER001" };

    assert.equal(
      resolveAnnotationEvent(
        { type: "annotation-created", libraryID: 2, itemKey: "PAPER001", key: "ANN1", page: "1" },
        paper,
      ),
      null,
    );
    assert.equal(
      resolveAnnotationEvent(
        { type: "annotation-updated", libraryID: 1, itemKey: "OTHER", key: "ANN1" },
        paper,
      ),
      null,
    );
    assert.equal(
      resolveAnnotationEvent(
        { type: "annotation-deleted", libraryID: 1, itemKey: "PAPER001", key: "ANN1" },
        null,
      ),
      null,
    );
    assert.equal(
      resolveAnnotationEvent({ type: "note-created", libraryID: 1, itemKey: "PAPER001" }, paper),
      null,
    );
  });
});

describe("checkAnnotationSemantics and formatSemanticWarning", () => {
  it("flags common semantic conflicts without blocking valid combinations", () => {
    const taxonomyYellow = checkAnnotationSemantics({
      color: "yellow",
      style: "highlight",
      comment: "[分类] 三大方法范式",
    });
    assert.equal(taxonomyYellow.length, 1);
    assert.match(formatSemanticWarning(taxonomyYellow), /purple/);

    const mechUnderline = checkAnnotationSemantics({
      color: "purple",
      style: "underline",
      comment: "[机制] 门控注意力路由",
    });
    assert.equal(mechUnderline.length, 1);
    assert.match(formatSemanticWarning(mechUnderline), /highlight/);

    const verifyAuthor = checkAnnotationSemantics({
      color: "red",
      tags: ["作者原文"],
      comment: "[核查] 引用编号似乎与参考文献不符",
    });
    assert.equal(verifyAuthor.length, 1);
    assert.match(formatSemanticWarning(verifyAuthor), /待核实/);

    const expNoClue = checkAnnotationSemantics({
      color: "green",
      tags: ["实验事实"],
      comment: "[结果] 这里可能存在某种优势",
    });
    assert.equal(expNoClue.length, 1);
    assert.match(formatSemanticWarning(expNoClue), /实验事实/);

    // 支持 hex 颜色反查
    assert.equal(
      checkAnnotationSemantics({ color: "#ffd400", comment: "[分类] 框架总览" }).length,
      1,
    );

    // 合规组合应返回空告警
    assert.deepEqual(
      checkAnnotationSemantics({
        color: "purple",
        style: "highlight",
        tags: ["方法", "作者原文"],
        comment: "[分类] 按训练目标分为三类",
      }),
      [],
    );
    assert.deepEqual(
      checkAnnotationSemantics({
        color: "green",
        style: "highlight",
        tags: ["实验", "实验事实"],
        comment: "[结果] Table 2 中准确率提升 4.2%",
      }),
      [],
    );
    assert.equal(formatSemanticWarning([]), "");
  });
});

describe("summarizeAnnotations and formatAnnotationSummaryHeader", () => {
  it("computes deterministic counts, comment length, non-standard tags and duplicate quotes", () => {
    const longComment = "长".repeat(55);
    const summary = summarizeAnnotations([
      {
        type: "highlight",
        color: "#ffd400",
        text: "Same Quote  Here",
        comment: longComment,
        tags: ["方法", "#实验事实", "脉络"],
      },
      {
        type: "underline",
        color: "#2ea8e5",
        text: "same quote here",
        comment: "<b>短</b>",
        tags: ["核心结论", "AI辅助"],
      },
      {
        type: "highlight",
        color: "#123456",
        text: "Unique text",
        comment: "",
        tags: ["作者原文"],
      },
    ]);

    assert.equal(summary.total, 3);
    assert.equal(summary.colors.yellow, 1);
    assert.equal(summary.colors.blue, 1);
    assert.equal(summary.colors.unknown, 1);
    assert.equal(summary.styles["highlight"], 2);
    assert.equal(summary.styles["underline"], 1);
    assert.equal(summary.maxCommentLength, 55);
    assert.equal(summary.overTarget50, 1);
    assert.deepEqual(summary.nonStandardTags, ["#实验事实", "脉络", "核心结论"]);
    assert.equal(summary.duplicateQuotes.length, 1);
    assert.equal(summary.duplicateQuotes[0]?.count, 2);

    const header = formatAnnotationSummaryHeader(summary);
    assert.match(header, /total=3/);
    assert.match(header, /yellow=1/);
    assert.match(header, /unknown=1/);
    assert.match(header, /max=55, over50=1/);
    assert.match(header, /#实验事实/);
    assert.match(header, /脉络/);
    assert.match(header, /x2/);
  });
});
