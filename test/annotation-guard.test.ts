import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { assertEditablePaperAnnotation } from "../src/core/tools/annotation-guard.ts";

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
      assertEditablePaperAnnotation(makeAnnotation(), { id: 100, isAttachment: () => false }, "删除"),
    );
    assert.doesNotThrow(() =>
      assertEditablePaperAnnotation(makeAnnotation(), { id: 10, isAttachment: () => true }, "修改"),
    );
  });

  it("rejects missing, non-annotation, deleted, external, read-only, and cross-paper annotations", () => {
    const paper = { id: 100, isAttachment: () => false };
    const attachment = { id: 10, isAttachment: () => true };

    assert.throws(() => assertEditablePaperAnnotation(null, paper, "删除"), /仅可删除当前论文的可编辑批注/);
    assert.throws(() => assertEditablePaperAnnotation(undefined, paper, "修改"), /仅可修改当前论文的可编辑批注/);
    assert.throws(
      () => assertEditablePaperAnnotation(makeAnnotation({ isAnnotation: () => false }), paper, "删除"),
      /仅可删除当前论文的可编辑批注/,
    );
    assert.throws(
      () => assertEditablePaperAnnotation(makeAnnotation({ deleted: true }), paper, "删除"),
      /仅可删除当前论文的可编辑批注/,
    );
    assert.throws(
      () => assertEditablePaperAnnotation(makeAnnotation({ annotationIsExternal: true }), paper, "删除"),
      /仅可删除当前论文的可编辑批注/,
    );
    assert.throws(
      () => assertEditablePaperAnnotation(makeAnnotation({ isEditable: () => false }), paper, "删除"),
      /仅可删除当前论文的可编辑批注/,
    );
    assert.throws(
      () => assertEditablePaperAnnotation(makeAnnotation({ parentItem: { parentID: 999 } }), paper, "删除"),
      /仅可删除当前论文的可编辑批注/,
    );
    assert.throws(
      () => assertEditablePaperAnnotation(makeAnnotation({ parentID: 999 }), attachment, "修改"),
      /仅可修改当前论文的可编辑批注/,
    );
  });
});
