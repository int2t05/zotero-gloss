import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import {
  constants,
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { writeToolLabels } from "../src/shared/tool-access.ts";
import { generateSamplePdf } from "./smoke-gui-helpers.mjs";
import { evaluatePrompt } from "./prompt-score.mjs";
import { forward, redact } from "./smoke-live-relay.mjs";
import { loadLiveConfig } from "./smoke-live.mjs";
import { toolCases } from "./tool-cases.mjs";

const json = process.argv.slice(2).includes("--json");
function progress(...args) {
  if (!json) console.log(...args);
}

function fingerprint(data) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex").slice(0, 16);
}

function readRun(path) {
  const { model, revision, tasks } = JSON.parse(readFileSync(join(path, "manifest.json"), "utf8"));
  if (!tasks?.length) throw Error("缺少任务清单");
  progress(model, revision);
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length) throw Error("重复任务");
  const rows = tasks.map(({ id, ...task }) => {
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
      trace: events.length ? resolve(path, id, "trace.jsonl") : null,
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
  return { model, revision, rows };
}

const CANDIDATE_CONTENT_ERROR = "请使用非空 UTF-8 普通文本文件（最多 64 KiB，不含密钥）";

function computeDelta(currentScore, baseScore) {
  return Number((currentScore - baseScore).toFixed(2));
}

function report(dir, base, id, persist) {
  const select = (runData) =>
    runData.rows.filter(({ task }) => !id || task.id === id || task.tool === id);
  const current = readRun(dir);
  const rows = select(current);
  if (!rows.length) throw Error("未找到匹配任务");
  persist?.(rows);
  const baseline = base && readRun(base);
  const previous = baseline && select(baseline);
  if (
    previous &&
    !isDeepStrictEqual(
      rows.map((r) => r.task),
      previous.map((r) => r.task),
    )
  )
    throw Error("题集或判据不同");
  const avg = (list) => (list.reduce((s, r) => s + r.score, 0) / list.length).toFixed(2);
  if (json) {
    const score = Number(avg(rows));
    const baseScore = previous ? Number(avg(previous)) : undefined;
    console.log(
      JSON.stringify({
        runDir: resolve(dir),
        model: current.model,
        revision: current.revision,
        score,
        ...(baseline
          ? {
              baseDir: resolve(base),
              baseModel: baseline.model,
              baseRevision: baseline.revision,
              baseScore,
              delta: computeDelta(score, baseScore),
            }
          : {}),
        results: rows.map(({ task, ...row }, i) => ({
          id: task.id,
          ...row,
          ...(previous
            ? { baseScore: previous[i].score, delta: computeDelta(row.score, previous[i].score) }
            : {}),
        })),
      }),
    );
    return;
  }
  for (const [i, r] of rows.entries()) {
    const before = previous?.[i];
    console.log(
      r.task.id,
      r.score,
      before ? "Δ " + computeDelta(r.score, before.score) : "",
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

function rethrowReadError(error) {
  if (error instanceof Error && typeof error.errno === "number" && typeof error.code === "string") {
    throw new InputError(`无法读取候选提示词文件（${error.code}）`, { cause: error });
  }
  throw error;
}

// 候选只作为文本，限制读入大小，避免误读设备、二进制或私有配置。
export async function candidate(path, key) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(rethrowReadError);
  try {
    const stat = await file.stat().catch(rethrowReadError);
    if (!stat.isFile() || stat.size > 65536) throw new InputError(CANDIDATE_CONTENT_ERROR);
    const raw = await file.readFile().catch(rethrowReadError);
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch {
      throw new InputError(CANDIDATE_CONTENT_ERROR);
    }
    if (!text.trim() || text.includes("\0") || text.includes(key)) {
      throw new InputError(CANDIDATE_CONTENT_ERROR);
    }
    return text;
  } finally {
    await file.close();
  }
}

// 只观察模型首次响应，候选文本不会被执行或写回项目。
async function run(filter, path) {
  if (process.env.CI) throw Error("CI 禁止真实请求");
  const { fixtures } = await import("./prompt-fixtures.mjs");
  const suite = await fixtures();
  const { tools, system, cases } = suite;
  const selected = [...cases, ...toolCases].filter(
    (c) => !filter || c.id === filter || c.tool === filter,
  );
  if (!selected.length) throw new InputError("未知任务");
  const { config } = await loadLiveConfig({ liveMode: "required", keep: false });
  const { model, apiKey, baseUrl } = config;
  if (path !== undefined) {
    const text = await candidate(path, apiKey);
    suite.taskPrompt(filter, text);
  }
  const root = join(homedir(), ".local", "state", "zotero-gloss", "prompts");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(root, new Date().toISOString() + "-"));
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const tasks = selected.map(
    ({ id, tool, positive, args, expected, forbidden, json, maxPages, user, history }) =>
      tool
        ? {
            id,
            tool,
            positive,
            args,
            writes: Object.keys(writeToolLabels),
            input: fingerprint([user, history]),
          }
        : { id, expected, forbidden, json, ...(maxPages !== undefined ? { maxPages } : {}) },
  );
  const save = (value) => redact(value, [apiKey]);
  writeFileSync(join(dir, "manifest.json"), save({ model, revision, tasks }), { mode: 0o600 });
  progress(dir);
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
      progress(i + 1, c.id);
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
class InputError extends Error {}

async function runCli() {
  try {
    const { values, positionals } = parseArgs({
      options: {
        json: { type: "boolean" },
        "prompt-file": { type: "string" },
        live: { type: "boolean" },
        case: { type: "string" },
      },
      allowPositionals: true,
    });
    const path = values["prompt-file"];
    if (path !== undefined && (!values.live || !values.case?.trim() || positionals.length))
      throw new InputError("--prompt-file 仅用于 --live --case ID");
    if (values.case === "outline") values.case = "outline-survey";
    if (values.case !== undefined && !values.case.trim()) throw Error("空任务编号");
    if (values.live && !positionals.length) await run(values.case, path);
    else if (!values.live && positionals.length >= 1 && positionals.length <= 2)
      report(positionals[0], positionals[1], values.case);
    else throw Error("node scripts/smoke-prompts.mjs --live [--case ID] 或 RUN [BASE]");
  } catch (e) {
    const error =
      e instanceof InputError || (!process.argv.includes("--live") && e.message?.length < 150)
        ? e.message
        : "提示词评测失败，请检查平台、配置和任务编号";
    if (json) console.log(JSON.stringify({ error }));
    else console.error(error);
    process.exitCode = 1;
  }
}

const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  await runCli();
}
