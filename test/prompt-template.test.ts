import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { it } from "node:test";
import { fixtures } from "../scripts/prompt-fixtures.mjs";

it("读取与回填所有模板保持输入不变，替换指令保留样例材料", async () => {
  const suite = await fixtures();
  const original = structuredClone({ ...suite, taskPrompt: undefined });
  for (const { id } of suite.cases) suite.taskPrompt(id, suite.taskPrompt(id));
  assert.deepEqual({ ...suite, taskPrompt: undefined }, original);
  assert.equal(
    execFileSync(process.execPath, ["scripts/prompt.mjs", "get", "outline"], { encoding: "utf8" }),
    suite.taskPrompt("outline-survey"),
  );
  const passage = "Adaptive scheduling reduced waiting time from 42 ms to 17 ms under fixed load.";
  const chart = "（合成图的文字模拟，无图片）Waiting time (ms): Baseline 42, Adaptive 17.";
  for (const [id, material] of [
    ["outline-survey", "<<<PAGE 3>>>"],
    ["explain", "42 ms"],
    ["summarize", "42 ms"],
    ["ask", "42 ms"],
    ["image-explain-text", "Baseline 42"],
  ] as const) {
    assert.ok(!suite.taskPrompt(id).includes(material));
    suite.taskPrompt(id, "替换");
    const item = suite.cases.find((c) => c.id === id);
    assert.ok(item?.user.includes(material) && item.user.includes("替换"));
  }

  const survey = `<<<PAGE 1>>>
Abstract. This qualitative survey groups scheduling policies by their response to workload changes. We synthesize fixed, adaptive and hybrid designs across three generations of dispatch systems.
1 Scope. We compare mechanisms in representative studies without pooling their numerical results.
<<<PAGE 2>>>
2 Taxonomy. Fixed rules [1] assign a static priority to every job before execution. Adaptive rules [2] evolved from fixed priorities by recomputing scores after each arrival. Repeated score updates improve responsiveness but increase decision costs relative to fixed rules.
3 Hybrid designs. Hybrid dispatch [3] combines fixed priorities for routine jobs with adaptive scoring for urgent jobs. This selective scoring reduces the update overhead of fully adaptive scheduling.
<<<PAGE 3>>>
4 Discussion. The surveyed studies use incompatible workloads and cannot establish a universal performance ranking. Our taxonomy emphasizes response time and may overlook fairness in shared queues.
5 Conclusion. Future comparisons should measure both decision latency and fairness on shared workloads.`;
  suite.taskPrompt("outline-survey", "综述指令");
  assert.equal(suite.cases.find((c) => c.id === "outline-survey")?.user, `综述指令\n${survey}`);

  suite.taskPrompt("explain", "解读指令");
  assert.equal(
    suite.cases.find((c) => c.id === "explain")?.user,
    `解读指令\n\nPDF 第 2 页\n> ${passage}`,
  );
  suite.taskPrompt("summarize", "总结：{text}");
  assert.equal(
    suite.cases.find((c) => c.id === "summarize")?.user,
    `总结：PDF 第 2 页\n> ${passage}`,
  );

  suite.taskPrompt("ask", "自定义提问");
  assert.equal(
    suite.cases.find((c) => c.id === "ask")?.user,
    `> ${passage}\n\n（第 2 页）\n\n自定义提问`,
  );

  suite.taskPrompt("image-explain-text", "图页 {page}");
  assert.equal(suite.cases.find((c) => c.id === "image-explain-text")?.user, `图页 2\n${chart}`);
});

it("工具正反例只替换同一描述，拒绝未知任务和空模板", async () => {
  const suite = await fixtures();
  const original = structuredClone({ ...suite, taskPrompt: undefined });
  suite.taskPrompt("paper_read-yes", "新描述");
  assert.equal(suite.taskPrompt("paper_read-no"), "新描述");
  suite.taskPrompt(
    "paper_read",
    original.tools.find((t) => t.function.name === "paper_read")?.function.description,
  );
  assert.deepEqual({ ...suite, taskPrompt: undefined }, original);
  assert.throws(() => suite.taskPrompt("unknown"));
  assert.throws(() => suite.taskPrompt("title", " "));
});
