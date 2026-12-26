import { test } from "node:test";
import assert from "node:assert/strict";
import { quotePrompt, translationPrompt } from "../src/core/selection/selection-prompt.ts";

test("划词保留公式、引用和分行，优先用 PDF 页序", () => {
  const selection = {
    text: "$& $1 $x^2$ [3]\r\n{{text}}",
    pageLabel: "xi",
    position: { pageIndex: 0 },
  };
  for (const token of ["{text}", "{{text}}"]) {
    assert.equal(
      quotePrompt(selection, "解释 " + token),
      "解释 PDF 第 1 页\n> $& $1 $x^2$ [3]\n> {{text}}",
    );
  }
  assert.equal(quotePrompt({ text: "A", pageLabel: "ix" }, "总结"), "总结\n\n印刷页 ix\n> A");
});

test("手动指定译文语言时不反转，提示词不重复嵌入引文", () => {
  const prompt = translationPrompt("English", "Keep MAS {{text}}", true);
  assert.match(prompt, /into English/);
  assert.match(prompt, /Keep MAS/);
  assert.doesNotMatch(prompt, /instead|\{text\}/);
  assert.match(translationPrompt("English", "", false), /简体中文 instead/);
  assert.match(translationPrompt("简体中文", "", false), /English instead/);
});
