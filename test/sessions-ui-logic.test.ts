import assert from "node:assert/strict";
import { test } from "node:test";
import { display, filterRows, selectionState } from "../src/web/sessions-logic.ts";

const a = {
  id: "a",
  title: " ",
  paperTitle: "",
  itemKey: "ABC",
  libraryID: 1,
  model: "",
  messageCount: 0,
  created: 1,
  updated: 1,
};
const b = { ...a, id: "b", title: "Test", paperTitle: "文献", libraryID: 2, messageCount: 3 };
const rows = [a, b];
test("回退文案参与搜索，当前文献按库和键匹配", () => {
  const d = display(a);
  assert.equal(d.title, "新会话");
  assert.equal(d.paper, "ABC");
  assert.equal(d.model, "未指定");
  assert.equal(d.messages, "空");
  assert.equal(display(b).messages, "3");
  assert.equal(display({ ...a, updated: Number.NaN }).time, "—");
  assert.deepEqual(filterRows(rows, "全部", " abc ", null), [a]);
  assert.deepEqual(filterRows(rows, "全部", "新会话", null), [a]);
  assert.deepEqual(filterRows(rows, "全部", "test", null), [b]);
  assert.deepEqual(filterRows(rows, "全部", "文献", null), [b]);
  assert.deepEqual(filterRows(rows, "空会话", "", null), [a]);
  assert.deepEqual(filterRows(rows, "当前文献", "", a), [a]);
  assert.deepEqual(filterRows(rows, "当前文献", "", null), []);
});
test("刷新裁剪选择和确认，计算半选、全选和空会话数", () => {
  const selected = new Set(["a", "gone"]);
  assert.deepEqual(selectionState(rows, selected, "gone"), {
    ids: new Set(["a"]),
    row: null,
    all: false,
    partial: true,
    empty: 1,
  });
  assert.deepEqual(selectionState([a], selected, "a"), {
    ids: new Set(["a"]),
    row: "a",
    all: true,
    partial: false,
    empty: 1,
  });
  assert.equal(selectionState([], selected, null).all, false);
});
