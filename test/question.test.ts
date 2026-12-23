import { test } from "node:test";
import assert from "node:assert/strict";
import { composeQuestion } from "../src/shared/question.ts";

test("正文和配图同时提问，段落、公式与各自页码保留", () => {
  const images = ["2", "2", "3"].map((pageLabel) => ({ pageLabel }));
  const result = composeQuestion("  解释  ", { text: "A\r\n$x$", pageLabel: "i" }, images);
  assert.equal(result, "> A\n> $x$\n\n（第 i 页）\n\n（图片来自第 2、3 页）\n\n解释");
});

test("纯文字直发，只有引用时给出默认问题", () => {
  assert.equal(composeQuestion("问题", null, []), "问题");
  assert.equal(
    composeQuestion("", { text: "原文", pageLabel: "" }, []),
    "> 原文\n\n请结合论文解释所选内容。",
  );
});
