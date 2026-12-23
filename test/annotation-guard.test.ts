import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  assertEditablePaperAnnotation,
  parseAnnotationViewport,
} from "../src/core/tools/annotation-guard.ts";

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
