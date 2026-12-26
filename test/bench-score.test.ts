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
    { type: "tool", name: "paper_search", result: "match" },
    { type: "tool", name: "paper_read", result: "BERT 42" },
    { type: "response", answer: "bert 42 [Page 2]", usage: { total_tokens: 19 } },
    accepted,
  ];
  assert.equal(score(paper, "agent", events).score, 100);
  assert.equal(score(paper, "agent", events.slice(2)).score, 60);
  assert.equal(
    score(paper, "agent", [{ type: "response", answer: "BERT 142 [Page 3]" }, accepted]).score,
    20,
  );
  assert.equal(score(paper, "agent", []).score, 0);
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
  const run = () => score(paper, "outline", [{ type: "outline", outline }, accepted]);
  assert.equal(run().score, 100);
  anchor.page = 4;
  assert.ok(outline.sections[0]);
  outline.sections[0].summary = "模型";
  assert.equal(run().score, 50);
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
        papers: [{ ...paper, id: "p", page, question: "Q", title: "T" }],
      }),
    );
  const base = join(dir, "base");
  mkdirSync(base);
  manifest(dir);
  manifest(base);
  mkdirSync(join(dir, "p", "agent"), { recursive: true });
  writeFileSync(join(dir, "p", "agent", "trace.jsonl"), JSON.stringify(accepted));
  const run = () =>
    spawnSync(process.execPath, ["scripts/bench-score.mjs", dir, base], { encoding: "utf8" });
  assert.match(run().stdout, /总分 10.*\+10/);
  manifest(base, 1);
  assert.equal(run().status, 1);
});
