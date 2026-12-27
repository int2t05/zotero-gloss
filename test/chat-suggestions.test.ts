import assert from "node:assert/strict";
import test from "node:test";
import { suggestQuestions } from "../src/shared/chat-suggestions.ts";

test("综述标题优先于摘要中的实验关键词", () => {
  const questions = suggestQuestions({
    itemType: "journalArticle",
    title: "A Survey of Scheduling",
    abstract: "We compare experimental results.",
  });
  assert.equal(questions.length, 3);
  assert.equal(questions[0]?.[0], "梳理流派");
});
test("按条目类型和中英文摘要选择问题，信息不足则回退", () => {
  for (const [itemType, title, abstract, label] of [
    ["thesis", "学位论文", "本文提出一种方法", "梳理论证"],
    ["book", "教材", "基础知识", "章节导读"],
    ["conferencePaper", "Scheduling", "We propose a new algorithm.", "解释方法"],
    ["journalArticle", "调度", "通过实验验证", "解释方法"],
    ["journalArticle", "调度", "本文综述了现有工作", "梳理流派"],
    ["book", "Survey", "  ", "概括全文"],
    ["journalArticle", "新闻", "A preview of events.", "概括全文"],
  ] as const) {
    const questions = suggestQuestions({ itemType, title, abstract });
    assert.equal(questions[0]?.[0], label);
    assert.equal(questions.length, 3);
  }
});
