import assert from "node:assert/strict";
import test from "node:test";
import { score } from "../scripts/bench-score.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const paper = {
  page: 2,
  pages: 3,
  answers: ["42", "BERT"],
  topics: ["attention|注意力", "encoder"],
};
const accepted = { type: "acceptance", ok: true, elapsedMs: 50 };
test("Agent 要同时具备工具证据、答案和正确引用", () => {
  const events = [
    { type: "tool", name: "paper_search", result: "1. [p.2] BERT" },
    { type: "tool", name: "paper_read", result: "[Page 2] BERT 42" },
    { type: "response", answer: "42 bert [Page 2]", usage: { total_tokens: 19 } },
    accepted,
  ];
  assert.equal(score(paper, "agent", events).score, 100);
  assert.equal(score(paper, "agent", [...events].reverse()).checks.tools, false);
  assert.equal(
    score(paper, "agent", [
      { type: "tool", name: "paper_search", result: "No results" },
      ...events.slice(1),
    ]).checks.tools,
    false,
  );
  assert.equal(score(paper, "agent", events.slice(2)).score, 60);
  assert.equal(
    score(paper, "agent", [{ type: "response", answer: "bert 42 [Page 2]" }]).checks.answer,
    false,
  );
  assert.equal(
    score(paper, "agent", [{ type: "tool", name: "paper_read", result: "[Page 1] 42 BERT" }]).checks
      .evidence,
    false,
  );
  assert.equal(
    score(paper, "agent", [{ type: "response", answer: "BERT 142 [Page 3]" }, accepted]).score,
    20,
  );
  assert.equal(score(paper, "agent", [{ type: "response", answer: "bert 42.5" }]).score, 0);
  assert.equal(score(paper, "agent", [{ type: "response", answer: "bert 42,000" }]).score, 0);
  assert.equal(score(paper, "agent", []).score, 0);
});
test("数字边界排除千分位逗号但保留逗号分隔列表与完整千分位词条", () => {
  const numericPaper = { ...paper, answers: ["148"] };
  const answerCheck = (answer: string) =>
    score(numericPaper, "agent", [{ type: "response", answer }]).checks.answer;
  assert.equal(answerCheck("1,148"), false);
  assert.equal(answerCheck("12,148"), false);
  assert.equal(answerCheck("148,000"), false);
  assert.equal(answerCheck("148"), true);
  assert.equal(answerCheck("1, 148"), true);
  assert.equal(answerCheck("148, 200"), true);
  assert.equal(answerCheck("结果148项"), true);

  const groupedPaper = { ...paper, answers: ["1,148"] };
  assert.equal(
    score(groupedPaper, "agent", [{ type: "response", answer: "共 1,148 例" }]).checks.answer,
    true,
  );
  assert.equal(
    score(groupedPaper, "agent", [{ type: "response", answer: "共 12,148 例" }]).checks.answer,
    false,
  );

  const leadingPaper = { ...paper, answers: ["1"] };
  assert.equal(
    score(leadingPaper, "agent", [{ type: "response", answer: "共 1,148 例" }]).checks.answer,
    false,
  );
});
test("脉络检查嵌套页码和主题同义词，忽略原文引用中的关键词", () => {
  const anchor = { page: 2, quote: "encoder" };
  const outline = {
    oneLine: "注意力",
    sections: [
      {
        title: "方法",
        summary: "encoder",
        children: [{ title: "背景", summary: "说明", anchors: [anchor] }],
      },
    ],
  };
  const run = () =>
    score(paper, "outline", [
      { type: "request", messages: [{ role: "user", content: "<<<PAGE 2>>> encoder" }] },
      { type: "outline", outline },
      accepted,
    ]);
  assert.equal(run().score, 100);
  const caption = { page: 2, figure: "Table 1", caption: "encoder" };
  const mixed = score(paper, "outline", [
    { type: "request", messages: [{ role: "user", content: "<<<PAGE 2>>> encoder" }] },
    {
      type: "outline",
      outline: {
        oneLine: "注意力",
        sections: [
          { title: "方法", summary: "encoder", anchors: [caption, { page: 2, quote: "wrong" }] },
        ],
      },
    },
    accepted,
  ]);
  assert.equal(mixed.score, 90);
  assert.deepEqual(mixed.missing, ["2@p2"]);
  anchor.quote = "invented";
  assert.equal(run().checks.quotes, false);
  anchor.page = 4;
  assert.ok(outline.sections[0]);
  outline.sections[0].summary = "模型";
  assert.equal(run().score, 40);
  assert.equal(score(paper, "outline", []).score, 0);
});
test("离线对比缺失阶段计零，拒绝换题", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gloss-score-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = (path: string, page = 2) =>
    writeFileSync(
      join(path, "manifest.json"),
      JSON.stringify({
        model: "m",
        revision: "r",
        papers: [{ ...paper, id: "pmed.1000316", page, question: "Q", title: "T" }],
      }),
    );
  const base = join(dir, "base");
  mkdirSync(base);
  manifest(dir);
  manifest(base);
  mkdirSync(join(dir, "pmed.1000316", "agent"), { recursive: true });
  writeFileSync(join(dir, "pmed.1000316", "agent", "trace.jsonl"), JSON.stringify(accepted));
  const run = () =>
    spawnSync(process.execPath, ["scripts/bench-score.mjs", dir, base], { encoding: "utf8" });
  assert.match(run().stdout, /总分 10.*\+10/);
  manifest(base, 1);
  assert.equal(run().status, 1);
});
test("manifest 校验拒绝空词条、空白词条与非法类型", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gloss-score-manifest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const badCases: Array<Record<string, unknown>> = [
    { answers: [""] },
    { answers: ["   "] },
    { answers: ["42", 123] },
    { answers: "42" },
    { topics: [""] },
    { topics: ["   "] },
    { topics: ["attention| "] },
    { topics: ["|attention"] },
    { topics: "attention" },
  ];
  for (const overrides of badCases) {
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        model: "m",
        revision: "r",
        papers: [{ ...paper, id: "pmed.1000316", question: "Q", title: "T", ...overrides }],
      }),
    );
    const res = spawnSync(process.execPath, ["scripts/bench-score.mjs", dir], { encoding: "utf8" });
    assert.equal(res.status, 1, `expected failure for ${JSON.stringify(overrides)}`);
    assert.match(res.stderr, /无效的 manifest/);
  }
});
