import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import * as esbuild from "esbuild";
import { bundleAndImport } from "./helpers/stub-bundle.ts";
import {
  assertEditablePaperAnnotation,
  checkAnnotationSemantics,
  findOverlappingAnnotations,
  formatAnnotationSummaryHeader,
  formatOverlapWarning,
  formatSemanticWarning,
  isDisallowedTag,
  parsePositionRects,
  rectsOverlap,
  summarizeAnnotations,
} from "../src/core/annotation/annotation-guard.ts";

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
      "../platform/config",
      `export const getSettings = () => ({ annotationColor: "#a28ae5", annotationTag: "AI辅助", readingColors: "{}" });`,
    ],
    [
      "../pdf/paper",
      `
      export const getMainAttachment = async (item) => item;
      export const findByKeyAcrossLibraries = (key) => globalThis.__testAnns.find((a) => a.key === key) || null;
      `,
    ],
    [
      "../platform/reader-utils",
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
      contents: `export * from "./src/core/annotation/annotate.ts";`,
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
          build.onResolve(
            { filter: /^\.\.\/(pdf\/paper|platform\/(config|reader-utils))$/ },
            (args) => {
              if (stubs.has(args.path)) return { path: args.path, namespace: "stub" };
              return null;
            },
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
      target: unknown,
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

  it("rejects read-only attachment when isEditable returns false and allows when isEditable returns true", async () => {
    const saved: Record<string, unknown>[] = [];
    const mod = await loadAnnotateHarness(["hello world"], ["1"], [], saved);
    const readonlyAtt = {
      id: 10,
      isPDFAttachment: () => true,
      isEditable: () => false,
      getAnnotations: () => [],
    };

    await assert.rejects(
      () => mod.createHighlight(readonlyAtt, { quote: "hello world", page: 1 }),
      /不可编辑/,
    );
    assert.equal(saved.length, 0);

    const editableAtt = {
      id: 10,
      isPDFAttachment: () => true,
      isEditable: () => true,
      getAnnotations: () => [],
    };
    const created = await mod.createHighlight(editableAtt, { quote: "hello world", page: 1 });
    assert.equal(created.key, "NEWKEY01");
    assert.equal(saved.length, 1);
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
      libraryID: 1,
      parentID: 2,
      isEditable: () => true,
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

    Object.assign(Reflect.get(globalThis, "Zotero"), {
      Items: { getByLibraryAndKey: () => target },
    });
    const r = await mod.deleteAnnotation(
      { id: 2, libraryID: 1, isAttachment: () => true },
      "DEL00001",
    );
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
  it("flags legacy 脉络 and colorRoles-derived color synonym tags after normalizeTag", () => {
    for (const bad of [
      "脉络",
      "#脉络",
      "  #脉络  ",
      "yellow",
      "#YELLOW",
      "核心结论",
      "# 核心结论 ",
    ]) {
      assert.equal(isDisallowedTag(bad), true, `expected disallowed: ${bad}`);
    }
    for (const okTag of ["", "  ", "#", "方法", "#实验事实", "术语", "AI辅助"]) {
      assert.equal(isDisallowedTag(okTag), false, `expected allowed: ${okTag}`);
    }
  });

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

interface TestEditableAnnotation {
  key: string;
  deleted: boolean;
  annotationIsExternal: boolean;
  annotationComment: string;
  parentID: number;
  parentItem: { parentID: number };
  isAnnotation: () => boolean;
  isEditable: () => boolean;
  saveTx: () => Promise<void>;
  erase: () => Promise<void>;
}

function makeEditableFixture(
  key: string,
  overrides: Partial<TestEditableAnnotation> = {},
  calls: { saveTx: string[]; erase: string[] } = { saveTx: [], erase: [] },
): TestEditableAnnotation {
  return {
    key,
    deleted: false,
    annotationIsExternal: false,
    annotationComment: "",
    parentID: 10,
    parentItem: { parentID: 100 },
    isAnnotation: () => true,
    isEditable: () => true,
    saveTx: async () => {
      calls.saveTx.push(key);
    },
    erase: async () => {
      calls.erase.push(key);
    },
    ...overrides,
  };
}

async function loadPaperReadingModule() {
  const stubs = new Map<string, string>([
    ["./mineru", `export const cachedPdf = async () => null;`],
    [
      "../platform/reader-utils",
      `
      export const findReader = (id) => globalThis.__testFindReader?.(id) ?? null;
      export const getCurrentPageIndex = (reader) => reader?.currentPageIndex ?? null;
      `,
    ],
  ]);
  return bundleAndImport("src/core/pdf/paper.ts", stubs, {
    fresh: true,
    filter: /^(\.\/mineru|\.\.\/platform\/reader-utils)$/,
  }) as Promise<{
    resolveContextAttachment: (context: {
      refresh(): void;
      get(): { ref: { libraryID: number; itemKey: string }; attachmentID: number | null } | null;
    }) => Promise<{ ref: { libraryID: number; itemKey: string }; attachment: { id: number } }>;
    readPaperPage: (
      attachment: {
        id: number;
        isAttachment: () => boolean;
        isPDFAttachment?: () => boolean;
        attachmentText?: Promise<string>;
      },
      number?: number,
    ) => Promise<{ text: string; number: number; total: number }>;
  }>;
}

async function loadGuardedAnnotateModule() {
  const stubs = new Map<string, string>([
    ["../platform/config", `export const getSettings = () => ({ annotationTag: "AI辅助" });`],
    [
      "../pdf/paper",
      `
      export const findByKeyAcrossLibraries = () => null;
      export const getMainAttachment = async () => null;
      `,
    ],
    [
      "../platform/reader-utils",
      `
      export const ensureReader = async () => null;
      export const getPageCount = async () => 0;
      export const getPageData = async () => ({ chars: [], viewBox: [0, 0, 100, 100] });
      export const getPageLabel = async () => "1";
      export const getCurrentPageIndex = () => 0;
      `,
    ],
  ]);
  return bundleAndImport("src/core/annotation/annotate.ts", stubs, {
    fresh: true,
    filter: /^\.\.\/(pdf\/paper|platform\/(config|reader-utils))$/,
  }) as Promise<{
    editPaperAnnotationComment: (
      attachment: {
        id: number;
        isAttachment: () => boolean;
        getAnnotations: () => readonly TestEditableAnnotation[];
      },
      key: string,
      previous: string,
      comment: string,
    ) => Promise<void>;
    appendPaperAnnotationComment: (
      attachment: {
        id: number;
        isAttachment: () => boolean;
        getAnnotations: () => readonly TestEditableAnnotation[];
      },
      key: string,
      markdown: string,
    ) => Promise<boolean>;
    softDeletePaperAnnotations: (
      attachment: {
        id: number;
        isAttachment: () => boolean;
        getAnnotations: () => readonly TestEditableAnnotation[];
      },
      keys: readonly string[],
      options?: {
        confirm?: (count: number) => boolean;
        beforeDelete?: () => Promise<void>;
      },
    ) => Promise<{ cancelled: boolean; deleted: string[]; failed: string[] }>;
  }>;
}

describe("resolveContextAttachment and readPaperPage", () => {
  it("validates ownership, deletion, attachment type, and async context switches", async () => {
    const mod = await loadPaperReadingModule();
    const g = globalThis as Record<string, unknown>;
    const prevZotero = g["Zotero"];
    try {
      const ctx = { ref: { libraryID: 1, itemKey: "PAPER1" }, attachmentID: 10 as number | null };
      const validAtt = {
        id: 10,
        key: "ATT1",
        libraryID: 1,
        deleted: false,
        parentItem: { key: "PAPER1" },
        isAttachment: () => true,
        getAnnotations: () => [],
      };
      const standaloneAtt = {
        id: 11,
        key: "PAPER1",
        libraryID: 1,
        deleted: false,
        parentItem: null,
        isAttachment: () => true,
        getAnnotations: () => [],
      };

      await assert.rejects(
        () => mod.resolveContextAttachment({ refresh: () => {}, get: () => null }),
        /请先打开论文/,
      );

      let current: typeof ctx | null = ctx;
      g["Zotero"] = { Items: { get: () => validAtt, getByLibraryAndKey: () => null } };
      const resolved = await mod.resolveContextAttachment({
        refresh: () => {},
        get: () => current,
      });
      assert.equal(resolved.attachment.id, 10);

      // 独立附件（无 parentItem）按自身 key 与 ref.itemKey 匹配。
      g["Zotero"] = { Items: { get: () => standaloneAtt, getByLibraryAndKey: () => null } };
      const standalone = await mod.resolveContextAttachment({
        refresh: () => {},
        get: () => current,
      });
      assert.equal(standalone.attachment.id, 11);

      // 删除态、非附件、跨库、跨父文献均被拒绝。
      for (const bad of [
        null,
        { ...validAtt, deleted: true },
        { ...validAtt, isAttachment: () => false },
        { ...validAtt, libraryID: 2 },
        { ...validAtt, parentItem: { key: "OTHER" } },
      ]) {
        g["Zotero"] = { Items: { get: () => bad, getByLibraryAndKey: () => null } };
        await assert.rejects(
          () => mod.resolveContextAttachment({ refresh: () => {}, get: () => current }),
          /未找到当前论文附件/,
        );
      }

      // 异步解析主附件期间切换论文上下文时拒绝。
      const libCtx = { ref: { libraryID: 1, itemKey: "PAPER1" }, attachmentID: null };
      current = libCtx;
      // 将 validAtt 设为非 PDF 文件附件，以便走 async getBestAttachment 分支触发竞态切换。
      const nonPdfAtt = { ...validAtt, isPDFAttachment: () => false, isFileAttachment: () => true };
      g["Zotero"] = {
        Items: {
          get: () => [nonPdfAtt],
          getByLibraryAndKey: () => ({
            isAttachment: () => false,
            getAttachments: () => [10],
            getBestAttachment: async () => {
              current = { ref: { libraryID: 1, itemKey: "PAPER2" }, attachmentID: 20 };
              return nonPdfAtt;
            },
          }),
        },
      };
      await assert.rejects(
        () => mod.resolveContextAttachment({ refresh: () => {}, get: () => current }),
        /未找到当前论文附件/,
      );
    } finally {
      g["Zotero"] = prevZotero;
    }
  });

  it("reads default current page, clamps out-of-range pages, and rejects empty PDFs", async () => {
    const mod = await loadPaperReadingModule();
    const g = globalThis as Record<string, unknown>;
    const prevZotero = g["Zotero"];
    const prevFindReader = g["__testFindReader"];
    try {
      g["__testFindReader"] = () => ({ currentPageIndex: 1 });
      g["Zotero"] = {
        PDFWorker: {
          getFullText: async () => ({ text: "P1\fP2\fP3", totalPages: 3 }),
        },
        logError: () => {},
      };
      const att = {
        id: 50,
        isAttachment: () => true,
        isPDFAttachment: () => true,
      };
      assert.deepEqual(await mod.readPaperPage(att), { text: "P2", number: 2, total: 3 });
      assert.deepEqual(await mod.readPaperPage(att, 0), { text: "P1", number: 1, total: 3 });
      assert.deepEqual(await mod.readPaperPage(att, -5), { text: "P1", number: 1, total: 3 });
      assert.deepEqual(await mod.readPaperPage(att, 99), { text: "P3", number: 3, total: 3 });

      g["__testFindReader"] = () => null;
      assert.deepEqual(await mod.readPaperPage(att), { text: "P1", number: 1, total: 3 });

      g["Zotero"] = {
        PDFWorker: {
          getFullText: async () => ({ text: "", totalPages: 0 }),
        },
        logError: () => {},
      };
      const emptyAtt = {
        id: 51,
        isAttachment: () => true,
        isPDFAttachment: () => false,
        attachmentText: Promise.resolve(""),
      };
      await assert.rejects(() => mod.readPaperPage(emptyAtt), /此附件没有可读取的正文/);
    } finally {
      g["Zotero"] = prevZotero;
      g["__testFindReader"] = prevFindReader;
    }
  });
});

describe("editPaperAnnotationComment and softDeletePaperAnnotations", () => {
  it("guards edits against external/uneditable/cross-attachment/duplicate/stale state and preserves raw text", async () => {
    const mod = await loadGuardedAnnotateModule();
    const calls = { saveTx: [] as string[], erase: [] as string[] };
    const good = makeEditableFixture("A1", { annotationComment: "old **text**" }, calls);
    const ext = makeEditableFixture("EXT", { annotationIsExternal: true }, calls);
    const readonly = makeEditableFixture("RO", { isEditable: () => false }, calls);
    const deleted = makeEditableFixture("DEL", { deleted: true }, calls);
    const foreign = makeEditableFixture("FOR", { parentID: 999 }, calls);
    const dup1 = makeEditableFixture("DUP", {}, calls);
    const dup2 = makeEditableFixture("DUP", {}, calls);

    const attachment = {
      id: 10,
      isAttachment: () => true,
      getAnnotations: () => [good, ext, readonly, deleted, foreign, dup1, dup2],
    };

    await assert.rejects(
      () => mod.editPaperAnnotationComment(attachment, "EXT", "", "x"),
      /仅可修改当前论文的可编辑批注/,
    );
    await assert.rejects(
      () => mod.editPaperAnnotationComment(attachment, "RO", "", "x"),
      /仅可修改当前论文的可编辑批注/,
    );
    await assert.rejects(
      () => mod.editPaperAnnotationComment(attachment, "DEL", "", "x"),
      /仅可修改当前论文的可编辑批注/,
    );
    await assert.rejects(
      () => mod.editPaperAnnotationComment(attachment, "FOR", "", "x"),
      /仅可修改当前论文的可编辑批注/,
    );
    await assert.rejects(
      () => mod.editPaperAnnotationComment(attachment, "MISSING", "", "x"),
      /仅可修改当前论文的可编辑批注/,
    );
    await assert.rejects(
      () => mod.editPaperAnnotationComment(attachment, "DUP", "", "x"),
      /批注已变化，请刷新后重试/,
    );
    await assert.rejects(
      () => mod.editPaperAnnotationComment(attachment, "A1", "stale", "x"),
      /批注已变化，请刷新后重试/,
    );
    assert.deepEqual(calls.saveTx, []);

    const rawNext = "raw **markdown** <b>html</b> $x^2$";
    await mod.editPaperAnnotationComment(attachment, "A1", "old **text**", rawNext);
    assert.equal(good.annotationComment, rawNext);
    assert.deepEqual(calls.saveTx, ["A1"]);
    assert.deepEqual(calls.erase, []);
  });

  it("appends markdown-converted comment via guards and returns false when key is missing", async () => {
    const mod = await loadGuardedAnnotateModule();
    const calls = { saveTx: [] as string[], erase: [] as string[] };
    const empty = makeEditableFixture("EMPTY", { annotationComment: "" }, calls);
    const existing = makeEditableFixture("EXIST", { annotationComment: "已有评语" }, calls);
    const ext = makeEditableFixture("EXT", { annotationIsExternal: true }, calls);
    const readonly = makeEditableFixture("RO", { isEditable: () => false }, calls);
    const deleted = makeEditableFixture("DEL", { deleted: true }, calls);
    const notAnn = makeEditableFixture("NANN", { isAnnotation: () => false }, calls);
    const foreign = makeEditableFixture("FOR", { parentID: 999 }, calls);
    const dup1 = makeEditableFixture("DUP", {}, calls);
    const dup2 = makeEditableFixture("DUP", {}, calls);

    const attachment = {
      id: 10,
      isAttachment: () => true,
      getAnnotations: () => [empty, existing, ext, readonly, deleted, notAnn, foreign, dup1, dup2],
    };

    assert.equal(await mod.appendPaperAnnotationComment(attachment, "MISSING", "**新**"), false);
    await assert.rejects(
      () => mod.appendPaperAnnotationComment(attachment, "DUP", "x"),
      /批注已变化，请刷新后重试/,
    );
    for (const bad of ["EXT", "RO", "DEL", "NANN", "FOR"]) {
      await assert.rejects(
        () => mod.appendPaperAnnotationComment(attachment, bad, "x"),
        /仅可修改当前论文的可编辑批注/,
      );
    }
    assert.deepEqual(calls.saveTx, []);

    assert.equal(await mod.appendPaperAnnotationComment(attachment, "EMPTY", "**重点**"), true);
    assert.equal(empty.annotationComment, "<b>重点</b>");
    assert.equal(await mod.appendPaperAnnotationComment(attachment, "EXIST", "*补充* $x^2$"), true);
    assert.equal(existing.annotationComment, "已有评语\n\n<i>补充</i> x<sup>2</sup>");
    assert.deepEqual(calls.saveTx, ["EMPTY", "EXIST"]);
    assert.deepEqual(calls.erase, []);
  });

  it("validates batch selection and rejects invalid, missing, and duplicate annotation records", async () => {
    const mod = await loadGuardedAnnotateModule();
    const calls = { saveTx: [] as string[], erase: [] as string[] };
    const good = makeEditableFixture("A1", {}, calls);
    const ext = makeEditableFixture("EXT", { annotationIsExternal: true }, calls);
    const readonly = makeEditableFixture("RO", { isEditable: () => false }, calls);
    const foreign = makeEditableFixture("FOR", { parentID: 999 }, calls);
    const dup1 = makeEditableFixture("DUP", {}, calls);
    const dup2 = makeEditableFixture("DUP", {}, calls);
    const attachment = {
      id: 10,
      isAttachment: () => true,
      getAnnotations: () => [good, ext, readonly, foreign, dup1, dup2],
    };

    let confirmCalled = false;
    const confirm = () => {
      confirmCalled = true;
      return true;
    };

    await assert.rejects(
      () => mod.softDeletePaperAnnotations(attachment, [], { confirm }),
      /选择包含已变化或不可编辑的批注/,
    );
    await assert.rejects(
      () => mod.softDeletePaperAnnotations(attachment, ["A1", "MISSING"], { confirm }),
      /选择包含已变化或不可编辑的批注/,
    );
    await assert.rejects(
      () => mod.softDeletePaperAnnotations(attachment, ["DUP"], { confirm }),
      /选择包含已变化或不可编辑的批注/,
    );
    await assert.rejects(
      () => mod.softDeletePaperAnnotations(attachment, ["EXT"], { confirm }),
      /仅可删除当前论文的可编辑批注/,
    );
    await assert.rejects(
      () => mod.softDeletePaperAnnotations(attachment, ["RO"], { confirm }),
      /仅可删除当前论文的可编辑批注/,
    );
    await assert.rejects(
      () => mod.softDeletePaperAnnotations(attachment, ["FOR"], { confirm }),
      /仅可删除当前论文的可编辑批注/,
    );
    assert.equal(confirmCalled, false);
    assert.deepEqual(calls.saveTx, []);
    assert.deepEqual(calls.erase, []);
  });

  it("cancels safely, rejects context switch after confirm, and soft-deletes deduplicated keys without erase", async () => {
    const mod = await loadGuardedAnnotateModule();
    const calls = { saveTx: [] as string[], erase: [] as string[] };
    const a1 = makeEditableFixture("A1", {}, calls);
    const a2 = makeEditableFixture("A2", {}, calls);
    const attachment = {
      id: 10,
      isAttachment: () => true,
      getAnnotations: () => [a1, a2],
    };

    // 取消确认不执行任何写入。
    let seenCount = 0;
    const cancelled = await mod.softDeletePaperAnnotations(attachment, ["A1", "A1", "A2"], {
      confirm: (count) => {
        seenCount = count;
        return false;
      },
    });
    assert.equal(seenCount, 2);
    assert.deepEqual(cancelled, { cancelled: true, deleted: [], failed: [] });
    assert.equal(a1.deleted, false);
    assert.equal(a2.deleted, false);
    assert.deepEqual(calls.saveTx, []);
    assert.deepEqual(calls.erase, []);

    // 确认后切换论文上下文必须拒绝删除。
    await assert.rejects(
      () =>
        mod.softDeletePaperAnnotations(attachment, ["A1"], {
          confirm: () => true,
          beforeDelete: async () => {
            throw new Error("当前论文已变化");
          },
        }),
      /当前论文已变化/,
    );
    assert.equal(a1.deleted, false);
    assert.deepEqual(calls.saveTx, []);
    assert.deepEqual(calls.erase, []);

    // 确认期间批注状态变为不可编辑时，写入前二次校验拦截；同时验证原地修改 keys 不影响已快照列表。
    const mutableKeys = ["A1"];
    await assert.rejects(
      () =>
        mod.softDeletePaperAnnotations(attachment, mutableKeys, {
          confirm: () => {
            mutableKeys.push("A2");
            a1.annotationIsExternal = true;
            return true;
          },
        }),
      /仅可删除当前论文的可编辑批注/,
    );
    a1.annotationIsExternal = false;
    assert.equal(a1.deleted, false);
    assert.deepEqual(calls.saveTx, []);

    const snapKeys = ["A1"];
    const snapOk = await mod.softDeletePaperAnnotations(attachment, snapKeys, {
      confirm: () => {
        snapKeys.push("A2");
        return true;
      },
    });
    assert.deepEqual(snapOk, { cancelled: false, deleted: ["A1"], failed: [] });
    assert.equal(a1.deleted, true);
    assert.equal(a2.deleted, false);
    a1.deleted = false;
    calls.saveTx.length = 0;

    // 合法批量软删除：输入重复 key 去重后仅写入一次，绝不调用 erase。
    const ok = await mod.softDeletePaperAnnotations(attachment, ["A1", "A1", "A2"], {
      confirm: () => true,
      beforeDelete: async () => {},
    });
    assert.deepEqual(ok, { cancelled: false, deleted: ["A1", "A2"], failed: [] });
    assert.equal(a1.deleted, true);
    assert.equal(a2.deleted, true);
    assert.deepEqual(calls.saveTx, ["A1", "A2"]);
    assert.deepEqual(calls.erase, []);
  });

  it("restores deleted flag, logs errors, and reports accurate counts on partial or total saveTx failure", async () => {
    const mod = await loadGuardedAnnotateModule();
    const g = globalThis as Record<string, unknown>;
    const prevZotero = g["Zotero"];
    const logged: unknown[] = [];
    g["Zotero"] = { logError: (err: unknown) => logged.push(err) };
    try {
      const calls = { saveTx: [] as string[], erase: [] as string[] };
      const a1 = makeEditableFixture("A1", {}, calls);
      const a2 = makeEditableFixture(
        "A2",
        {
          saveTx: async () => {
            calls.saveTx.push("A2:fail");
            throw new Error("disk full");
          },
        },
        calls,
      );
      const a3 = makeEditableFixture("A3", {}, calls);
      const attachment = {
        id: 10,
        isAttachment: () => true,
        getAnnotations: () => [a1, a2, a3],
      };

      await assert.rejects(
        () => mod.softDeletePaperAnnotations(attachment, ["A1", "A2", "A3"]),
        /部分批注未能移入回收站（成功 2 条，失败 1 条：A2）/,
      );
      assert.equal(a1.deleted, true);
      assert.equal(a2.deleted, false);
      assert.equal(a3.deleted, true);
      assert.deepEqual(calls.saveTx, ["A1", "A2:fail", "A3"]);
      assert.deepEqual(calls.erase, []);
      assert.equal(logged.length, 1);

      await assert.rejects(
        () => mod.softDeletePaperAnnotations(attachment, ["A2"]),
        /未能将所选批注移入回收站（成功 0 条，失败 1 条：A2）/,
      );
      assert.equal(a2.deleted, false);
      assert.equal(logged.length, 2);
    } finally {
      g["Zotero"] = prevZotero;
    }
  });
});
