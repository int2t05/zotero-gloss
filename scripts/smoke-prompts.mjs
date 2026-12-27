import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { writeToolLabels } from "../src/shared/tool-access.ts";
import { generateSamplePdf } from "./smoke-gui-helpers.mjs";
import { evaluatePrompt } from "./prompt-score.mjs";
import { forward, redact } from "./smoke-live-relay.mjs";
import { loadLiveConfig } from "./smoke-live.mjs";
import { toolCases } from "./tool-cases.mjs";

function fingerprint(data) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex").slice(0, 16);
}

function readRun(path) {
  const { model, revision, tasks } = JSON.parse(readFileSync(join(path, "manifest.json"), "utf8"));
  if (!tasks?.length) throw Error("缺少任务清单");
  console.log(model, revision);
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length) throw Error("重复任务");
  return tasks.map(({ id, ...task }) => {
    if (!/^[a-z0-9_-]+$/.test(id)) throw Error("任务编号无效");
    let events = [];
    try {
      events = readFileSync(join(path, id, "trace.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const request = events.find((e) => e.type === "request");
    const response = events.find((e) => e.type === "response");
    const result = evaluatePrompt(
      { ...task, id, user: request?.messages.at(-1).content },
      response ?? {},
    );
    const missed = Object.keys(result.checks).filter((k) => !result.checks[k]);
    return {
      task: { ...task, id },
      ...result,
      missed,
      hash: request?.hash,
      tokens: response?.usage?.total_tokens,
      ms: response?.elapsedMs,
      choice:
        response?.calls?.map((c) => c?.name).join(",") ||
        response?.finish ||
        events.at(-1)?.code ||
        "missing",
    };
  });
}

function report(dir, base, id, persist) {
  const select = (path) =>
    readRun(path).filter(({ task }) => !id || task.id === id || task.tool === id);
  const rows = select(dir);
  if (!rows.length) throw Error("未找到匹配任务");
  persist?.(rows);
  const previous = base && select(base);
  if (
    previous &&
    !isDeepStrictEqual(
      rows.map((r) => r.task),
      previous.map((r) => r.task),
    )
  )
    throw Error("题集或判据不同");
  const avg = (list) => (list.reduce((s, r) => s + r.score, 0) / list.length).toFixed(2);
  for (const [i, r] of rows.entries()) {
    const before = previous?.[i];
    console.log(
      r.task.id,
      r.score,
      before ? "Δ " + (r.score - before.score) : "",
      r.missed.join(","),
      r.choice,
      r.hash,
      before && before.hash !== r.hash ? "输入变化" : "",
      r.tokens ?? "?",
      "tokens",
      r.ms ?? "?",
      "ms",
    );
  }
  for (const group of ["templates", "positive", "negative"]) {
    const filter = (r) =>
      (!r.task.tool ? "templates" : r.task.positive ? "positive" : "negative") === group;
    const list = rows.filter(filter);
    if (list.length)
      console.log(
        group,
        list.length,
        avg(list),
        previous ? "BASE " + avg(previous.filter(filter)) : "",
      );
  }
  console.log("总分", avg(rows), previous ? "BASE " + avg(previous) : "");
}

// 绕过工具执行层，仅观察模型的第一次决策。请求内容只来自版本库内的合成样例。
async function run(filter) {
  if (process.env.CI) throw Error("CI 禁止真实请求");
  const { fixtures } = await import("./prompt-fixtures.mjs");
  const { tools, system, cases } = await fixtures();
  const selected = [...cases, ...toolCases].filter(
    (c) => !filter || c.id === filter || c.tool === filter,
  );
  if (!selected.length) throw Error("未知任务");
  const { config } = await loadLiveConfig({ liveMode: "required", keep: false });
  const { model, apiKey, baseUrl } = config;
  const root = join(homedir(), ".local", "state", "zotero-gloss", "prompts");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(root, new Date().toISOString() + "-"));
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const tasks = selected.map(
    ({ id, tool, positive, args, expected, forbidden, json, user, history }) =>
      tool
        ? {
            id,
            tool,
            positive,
            args,
            writes: Object.keys(writeToolLabels),
            input: fingerprint([user, history]),
          }
        : { id, expected, forbidden, json },
  );
  const save = (value) => redact(value, [apiKey]);
  writeFileSync(join(dir, "manifest.json"), save({ model, revision, tasks }), { mode: 0o600 });
  console.log(dir);
  for (const [i, c] of selected.entries()) {
    const out = join(dir, c.id);
    mkdirSync(out, { mode: 0o700 });
    const record = (e) =>
      appendFileSync(
        join(out, "trace.jsonl"),
        save({ ...e, stage: c.id, time: new Date().toISOString() }) + "\n",
        { mode: 0o600 },
      );
    const messages = [
      ...(c.system === "" ? [] : [{ role: "system", content: c.system ?? system }]),
      ...(c.history ?? []),
      { role: "user", content: c.user },
    ];
    const body = {
      model,
      messages,
      ...(c.tool || c.allowTools ? { tools } : {}),
      stream: true,
      stream_options: { include_usage: true },
      temperature: 0,
      max_tokens: c.id === "outline-survey" ? 16000 : 2048,
    };
    const start = Date.now();
    try {
      if (c.image) {
        const png = execFileSync("pdftoppm", ["-png", "-singlefile", "-r", "100", "-"], {
          input: generateSamplePdf(),
        });
        messages.at(-1).content = [
          { type: "text", text: c.user },
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64," + png.toString("base64") },
          },
        ];
      }
      record({
        type: "request",
        ...body,
        messages: c.image
          ? [
              ...messages.slice(0, -1),
              { role: "user", content: c.user, image: "sample-pdf-page-1" },
            ]
          : messages,
        hash: fingerprint(body),
      });
      const upstream = await fetch(baseUrl + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(120000),
      });
      await forward(upstream, null, (e) => record({ ...e, elapsedMs: Date.now() - start }), [
        apiKey,
      ]);
      console.log(i + 1, c.id);
    } catch (error) {
      const code = /^LIVE_[A-Z_]+$/.test(error?.code) ? error.code : "LIVE_FAILED";
      record({ type: "failure", code });
      process.exitCode = 1;
      console.error(c.id, code);
      if (["LIVE_AUTH", "LIVE_RATE_LIMIT"].includes(code)) break;
    }
  }
  report(dir, undefined, undefined, (rows) =>
    writeFileSync(join(dir, "scores.json"), save(rows), { mode: 0o600 }),
  );
}
try {
  const { values, positionals } = parseArgs({
    options: { live: { type: "boolean" }, case: { type: "string" } },
    allowPositionals: true,
  });
  if (values.case !== undefined && !values.case.trim()) throw Error("空任务编号");
  if (values.live && !positionals.length) await run(values.case);
  else if (!values.live && positionals.length >= 1 && positionals.length <= 2)
    report(positionals[0], positionals[1], values.case);
  else throw Error("node scripts/smoke-prompts.mjs --live [--case ID] 或 RUN [BASE]");
} catch (e) {
  console.error(
    e.message?.length < 150 && !process.argv.includes("--live")
      ? e.message
      : "提示词评测失败，请检查平台、配置和任务编号",
  );
  process.exitCode = 1;
}
