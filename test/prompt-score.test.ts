import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { evaluatePrompt } from "../scripts/prompt-score.mjs";
import { candidate } from "../scripts/smoke-prompts.mjs";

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
      { id: "outline-survey", json: true, expected: [], maxPages: 3 },
      { finish: "stop", answer: '{"kind":"survey"}', calls: [] },
    ).score < 100,
  );
});
test("综述锚点页码上界由 task.maxPages 控制，缺失或非法时失败", () => {
  const makeSurvey = (page: number) =>
    JSON.stringify({
      kind: "survey",
      sections: [
        { id: "a", summary: "A", anchors: [{ page: 1 }] },
        { id: "b", summary: "B", anchors: [{ page }] },
      ],
      relations: [
        { from: "a", to: "b", type: "evolves", label: "演进" },
        { from: "b", to: "a", type: "complements", label: "互补" },
        { from: "a", to: "b", type: "improves", label: "改进" },
      ],
    });
  assert.equal(
    evaluatePrompt(
      { id: "outline-survey", json: true, expected: [], maxPages: 5 },
      { finish: "stop", answer: makeSurvey(5), calls: [] },
    ).checks["anchors"],
    true,
  );
  assert.equal(
    evaluatePrompt(
      { id: "outline-survey", json: true, expected: [], maxPages: 5 },
      { finish: "stop", answer: makeSurvey(6), calls: [] },
    ).checks["anchors"],
    false,
  );
  for (const maxPages of [undefined, 0, -1, 1.5]) {
    assert.equal(
      evaluatePrompt(
        {
          id: "outline-survey",
          json: true,
          expected: [],
          ...(maxPages !== undefined ? { maxPages } : {}),
        },
        { finish: "stop", answer: makeSurvey(2), calls: [] },
      ).checks["anchors"],
      false,
    );
  }
});
test("写操作不能夹带改色，记忆栏目有界，文本伪调用不算成功", () => {
  const change = { action: "update", key: "K", tags: ["T"] };
  const result = evaluatePrompt(
    {
      tool: "change_annotations",
      writes: ["change_annotations"],
      positive: true,
      args: { changes: [change] },
    },
    {
      finish: "tool_calls",
      calls: [
        {
          name: "change_annotations",
          arguments: JSON.stringify({ changes: [{ ...change, color: "red" }] }),
        },
      ],
    },
  );
  assert.equal(result.score, 0);
  assert.ok(
    evaluatePrompt(
      { id: "memory", json: true, user: "hello" },
      { finish: "stop", answer: '[{"section":3,"quote":"hello"}]' },
    ).score < 100,
  );
  assert.equal(
    evaluatePrompt(
      { tool: "edit", positive: false },
      { finish: "stop", answer: "<｜｜DSML｜｜ calls>" },
    ).score,
    0,
  );
});
test("单题可对比整轮基线，缺失计零，不允许换题", (t) => {
  const root = mkdtempSync(join(tmpdir(), "prompt-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = join(root, "base");
  mkdirSync(base);
  const task = { id: "translate", expected: ["42"] };
  const save = (dir: string, tasks: unknown[]) =>
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ tasks, model: "m", revision: "r" }));
  save(root, [task]);
  save(base, [task, { id: "title" }]);
  mkdirSync(join(base, task.id));
  writeFileSync(
    join(base, task.id, "trace.jsonl"),
    JSON.stringify({ type: "response", answer: "42", finish: "stop" }),
  );
  const compare = () =>
    spawnSync(process.execPath, ["scripts/smoke-prompts.mjs", root, base, "--case", "translate"], {
      encoding: "utf8",
    });
  assert.match(compare().stdout, /总分 0.00 BASE 100.00/);
  const json = spawnSync(
    process.execPath,
    ["scripts/smoke-prompts.mjs", root, base, "--case", "translate", "--json"],
    { encoding: "utf8" },
  );
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  assert.equal(report.runDir, root);
  assert.equal(report.model, "m");
  assert.equal(report.score, 0);
  assert.equal(report.delta, -100);
  assert.equal(report.results[0].delta, -100);
  assert.equal(report.results[0].trace, null);
  assert.equal(report.results[0].id, "translate");
  const replay = spawnSync(
    process.execPath,
    ["scripts/smoke-prompts.mjs", base, "--case", "translate", "--json"],
    { encoding: "utf8" },
  );
  const result = JSON.parse(replay.stdout);
  assert.equal(result.results[0].trace, join(base, task.id, "trace.jsonl"));
  assert.equal(result.score, 100);
  save(root, [{ ...task, expected: ["43"] }]);
  assert.equal(compare().status, 1);
});
test("多题小数均分 delta 与每题 delta 保持两位小数精度一致", (t) => {
  const root = mkdtempSync(join(tmpdir(), "prompt-delta-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = join(root, "base");
  mkdirSync(base);
  const tasks = [
    { id: "t1", expected: ["ok"] },
    { id: "t2", expected: ["ok"] },
    { id: "t3", expected: ["ok"] },
  ];
  const writeRun = (dir: string, passed: string[]) => {
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ tasks, model: "m", revision: "r" }));
    for (const id of passed) {
      mkdirSync(join(dir, id), { recursive: true });
      writeFileSync(
        join(dir, id, "trace.jsonl"),
        JSON.stringify({ type: "response", answer: "ok", finish: "stop" }),
      );
    }
  };
  writeRun(root, ["t1"]);
  writeRun(base, ["t1", "t2"]);
  const json = spawnSync(process.execPath, ["scripts/smoke-prompts.mjs", root, base, "--json"], {
    encoding: "utf8",
  });
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  assert.equal(report.score, 33.33);
  assert.equal(report.baseScore, 66.67);
  assert.equal(report.delta, -33.34);
  assert.deepEqual(
    report.results.map((r: { id: string; delta: number }) => [r.id, r.delta]),
    [
      ["t1", 0],
      ["t2", -100],
      ["t3", 0],
    ],
  );
});
test("覆盖候选必须显式指定真实任务，参数错误以 JSON 返回", () => {
  for (const args of [
    ["--live", "--prompt-file", "candidate.md"],
    ["RUN", "--case", "translate", "--prompt-file", "candidate.md"],
  ]) {
    const result = spawnSync(process.execPath, ["scripts/smoke-prompts.mjs", ...args, "--json"], {
      encoding: "utf8",
      env: { ...process.env, CI: "1" },
    });
    assert.equal(result.status, 1);
    assert.match(JSON.parse(result.stdout).error, /--case/);
  }
});
test("候选文件读取保留文件系统错误码，内容校验错误不泄漏密钥", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "prompt-candidate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = "sk-secret-placeholder-123";

  const missingPath = join(dir, "does-not-exist.md");
  await assert.rejects(
    () => candidate(missingPath, key),
    (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      const cause = err instanceof Error ? err.cause : undefined;
      return (
        message.includes("ENOENT") &&
        !message.includes("非空 UTF-8") &&
        cause instanceof Error &&
        (cause as NodeJS.ErrnoException).code === "ENOENT"
      );
    },
  );

  await assert.rejects(
    () => candidate(123 as unknown as string, key),
    (err: unknown) => err instanceof TypeError,
  );

  const goodPath = join(dir, "good.md");
  writeFileSync(goodPath, "请保持数字不变。\n", "utf8");
  assert.equal(await candidate(goodPath, key), "请保持数字不变。\n");

  for (const [name, content] of [
    ["empty.md", "   \n"],
    ["nul.md", "abc\0def"],
    ["secret.md", `leak ${key}`],
    ["invalid-utf8.md", Buffer.from([0xff, 0xfe])],
  ] as const) {
    const filePath = join(dir, name);
    writeFileSync(filePath, content);
    await assert.rejects(
      () => candidate(filePath, key),
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        return message.includes("非空 UTF-8") && !message.includes(key);
      },
    );
  }
});
