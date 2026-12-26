import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePrompt } from "../scripts/prompt-score.mjs";

test("工具首选、参数与越权副调用分别判定，缺失响应不能通过反例", () => {
  const task = { id: "paper_read-yes", tool: "paper_read", positive: true, args: { pages: "2" } };
  const call = { name: task.tool, arguments: '{"pages":"2"}' };
  const result = (calls: unknown[]) => evaluatePrompt(task, { finish: "tool_calls", calls });
  assert.equal(result([call]).score, 100);
  assert.ok(result([{ ...call, arguments: "{}" }]).score < 100);
  assert.equal(result([call, { name: "edit", arguments: "{}" }]).score, 0);
  assert.equal(evaluatePrompt({ ...task, positive: false }, {}).score, 0);
  assert.equal(
    evaluatePrompt({ ...task, positive: false }, { finish: "stop", answer: "无需操作", calls: [] })
      .score,
    100,
  );
});
test("内置模板检查结构与禁用词，综述不能靠输出 survey 字符串得满分", () => {
  const task = { id: "title", expected: ["图"], forbidden: ["secret"], json: true };
  const run = (answer: string) => evaluatePrompt(task, { finish: "stop", answer, calls: [] });
  assert.equal(run('{"title":"图解"}').score, 100);
  assert.ok(run('{"title":"图 secret"}').score < 100);
  assert.ok(run("图").score < 100);
  assert.ok(
    evaluatePrompt(
      { id: "outline-survey", json: true, expected: [] },
      { finish: "stop", answer: '{"kind":"survey"}', calls: [] },
    ).score < 100,
  );
});
