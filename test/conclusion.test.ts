import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildConclusionSystemPrompt,
  conclusionSourceKey,
  normalizeConclusionSource,
  parseConclusionResponse,
  shouldSkipAutoConclusion,
} from "../src/core/conclusion.ts";

test("buildConclusionSystemPrompt 包含公式定界符、JSON 转义、语言与页码要求", () => {
  const prompt = buildConclusionSystemPrompt("简体中文");
  assert.match(prompt, /\$[^$]+\$/);
  assert.match(prompt, /\$\$[^$]*\$\$/);
  assert.match(prompt, /\\\\times/);
  assert.match(prompt, /简体中文/);
  assert.match(prompt, /\[p\. N\]\(page:N\)/);
  assert.match(prompt, /NEVER leave bare LaTeX fragments/i);
});

test("parseConclusionResponse 复用 extractJson 解析带围栏、说明文字、尾逗号与公式的响应", () => {
  const raw = [
    "以下是总结：",
    "```json",
    "{",
    '  "title": "矩阵维度与损失函数分析",',
    '  "conclusion": "- 输入向量为 $X_{1\\\\times n}$，权重 $\\\\alpha$ 归一化 [p. 3](page:3)\\n- 收敛速度提升 20% [p. 5](page:5)",',
    "}",
    "```",
    "如有需要可继续追问。",
  ].join("\n");
  const parsed = parseConclusionResponse(raw);
  assert.equal(parsed.title, "矩阵维度与损失函数分析");
  assert.equal(
    parsed.conclusion,
    "- 输入向量为 $X_{1\\times n}$，权重 $\\alpha$ 归一化 [p. 3](page:3)\n- 收敛速度提升 20% [p. 5](page:5)",
  );
});

test("parseConclusionResponse 对空字段省略、超长标题截断并在无 JSON 时抛错", () => {
  const parsed = parseConclusionResponse('{"title": "  ", "conclusion": "  - 要点 A  "}');
  assert.equal(parsed.title, undefined);
  assert.equal(parsed.conclusion, "- 要点 A");

  const longTitle = "一".repeat(60);
  const clipped = parseConclusionResponse(JSON.stringify({ title: longTitle, conclusion: "- x" }));
  assert.equal(clipped.title?.length, 40);

  assert.throws(() => parseConclusionResponse("没有任何 JSON 对象"), /JSON/);
});

test("conclusionSourceKey 与 normalizeConclusionSource 正确规范化来源标记", () => {
  assert.equal(conclusionSourceKey("s_123"), "conclusionSource:s_123");
  assert.equal(normalizeConclusionSource("auto"), "auto");
  assert.equal(normalizeConclusionSource("agent"), "agent");
  assert.equal(normalizeConclusionSource("manual"), null);
  assert.equal(normalizeConclusionSource(null), null);
  assert.equal(normalizeConclusionSource(undefined), null);
});

test("shouldSkipAutoConclusion 阻止自动总结静默覆盖 agent 记录，但允许手动强制刷新", () => {
  // agent 记录且非空：后台自动总结跳过
  assert.equal(shouldSkipAutoConclusion("agent", true, false), true);
  // 用户点击「重新生成」(force=true)：允许覆盖
  assert.equal(shouldSkipAutoConclusion("agent", true, true), false);
  // agent 来源但结论已为空：不跳过
  assert.equal(shouldSkipAutoConclusion("agent", false, false), false);
  // 自动摘要与历史无来源数据：允许后台更新
  assert.equal(shouldSkipAutoConclusion("auto", true, false), false);
  assert.equal(shouldSkipAutoConclusion(null, true, false), false);
});
