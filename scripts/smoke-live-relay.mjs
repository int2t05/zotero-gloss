import { randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { once } from "node:events";

export const readTools = ["paper_read", "paper_search", "paper_overview", "get_annotations"];
const DRAIN_TIMEOUT_MS = 5000;
// Node setTimeout 超过 32 位有符号整数上限会溢出退化为 1ms。
const MAX_DRAIN_TIMEOUT_MS = 2_147_483_647;
// 对 error 键维持 fail-closed 过滤，仅放行明确无敏感正文的诊断字段。
const ALLOWED_DIAGNOSTIC_KEYS = new Set(["isError", "errorCode", "error_code", "errorCount"]);
function failure(code) {
  return Object.assign(new Error(code), { code });
}

export function redact(value, secrets) {
  const strip = (text) =>
    text
      .replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, "")
      .replace(/Bearer\s+\S+/gi, "[redacted]");
  const json = JSON.stringify(value, (key, item) => {
    if (
      /reasoning|thinking|thought|signature|headers?|authorization|api[_-]?key|password|secret|^token$|error/i.test(
        key,
      ) &&
      !ALLOWED_DIAGNOSTIC_KEYS.has(key)
    )
      return undefined;
    if (typeof item !== "string") return item;
    return strip(item);
  });
  return secrets.reduce(
    (text, secret) => text.replaceAll(JSON.stringify(secret).slice(1, -1), "[redacted]"),
    json,
  );
}

export async function forward(upstream, res, record, secrets) {
  // 显式 null 表示仅记录不转发；拒绝 undefined 或不完整对象，避免静默丢失 SSE。
  if (
    res !== null &&
    (typeof res !== "object" ||
      typeof res.writeHead !== "function" ||
      typeof res.write !== "function" ||
      typeof res.end !== "function")
  )
    throw failure("LIVE_RELAY");
  if (!upstream.ok)
    throw failure(
      upstream.status === 401 || upstream.status === 403
        ? "LIVE_AUTH"
        : upstream.status === 429
          ? "LIVE_RATE_LIMIT"
          : "LIVE_UPSTREAM",
    );
  if (!upstream.headers.get("content-type")?.includes("text/event-stream"))
    throw failure("LIVE_UPSTREAM");
  if (res) res.writeHead(200, { "content-type": "text/event-stream" });
  let pending = "",
    answer = "",
    usage,
    finish,
    bytes = 0;
  const calls = [];
  for await (const chunk of upstream.body.pipeThrough(new TextDecoderStream())) {
    bytes += chunk.length;
    if (bytes > 4000000) throw failure("LIVE_SIZE");
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        if (!finish) throw failure("LIVE_INCOMPLETE");
        record({ type: "response", answer, calls, usage, finish });
        if (res) res.end("data: [DONE]\n\n");
        return;
      }
      const event = JSON.parse(data);
      if (event.error || !Array.isArray(event.choices)) throw failure("LIVE_STREAM");
      usage = event.usage ?? usage;
      for (const choice of event.choices) {
        finish = choice.finish_reason ?? finish;
        const delta = choice.delta ?? {};
        answer += delta.content ?? "";
        for (const part of delta.tool_calls ?? []) {
          const i = part.index ?? 0;
          if (!Number.isInteger(i) || i < 0 || i > 128) throw failure("LIVE_STREAM");
          calls[i] ??= { id: "", name: "", arguments: "" };
          const call = calls[i];
          call.id += part.id ?? "";
          call.name += part.function?.name ?? "";
          call.arguments += part.function?.arguments ?? "";
        }
      }
      // 上游只允许返回正常的流事件，错误正文不进入宿主。
      if (secrets.some((key) => data.includes(key))) throw failure("LIVE_STREAM");
      if (res) res.write("data: " + data + "\n\n");
    }
  }
  throw failure("LIVE_INCOMPLETE");
}

export async function withLiveRelay(
  { config, outDir, drainTimeoutMs = DRAIN_TIMEOUT_MS },
  stage,
  fn,
) {
  const url = new URL(config.baseUrl + "/chat/completions");
  const limit = stage === "agent" ? 8 : stage === "outline" ? 2 : 0;
  if (
    !limit ||
    !config.apiKey ||
    !Number.isFinite(drainTimeoutMs) ||
    drainTimeoutMs <= 0 ||
    drainTimeoutMs > MAX_DRAIN_TIMEOUT_MS ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw failure("LIVE_CONFIG");
  const apiKey = randomBytes(32).toString("hex");
  const secrets = [config.apiKey, apiKey];
  const record = (event) =>
    appendFileSync(
      join(outDir, "trace.jsonl"),
      redact({ ...event, time: new Date().toISOString(), stage }, secrets) + "\n",
      { mode: 0o600 },
    );
  const started = Date.now();
  const controller = new AbortController();
  const active = new Set();
  let count = 0,
    completed = 0,
    failed;
  async function handle(req, res) {
    if (
      req.method !== "POST" ||
      req.url !== "/v1/chat/completions" ||
      req.headers.authorization !== "Bearer " + apiKey
    ) {
      res.writeHead(403).end();
      return;
    }
    if (failed || ++count > limit) throw failure("LIVE_LIMIT");
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 2_000_000) throw failure("LIVE_SIZE");
    }
    const request = JSON.parse(body);
    if (secrets.some((secret) => body.includes(secret))) throw failure("LIVE_REQUEST");
    const { model, messages, tools = [], stream } = request;
    if (
      model !== config.model ||
      stream !== true ||
      !Array.isArray(messages) ||
      !Array.isArray(tools) ||
      tools.some(
        (tool) =>
          stage !== "agent" || tool.type !== "function" || !readTools.includes(tool.function?.name),
      ) ||
      request.functions ||
      request.web_search_options
    )
      throw failure("LIVE_REQUEST");
    const requestId = count;
    const start = Date.now();
    const turn = messages.filter((m) => m.role === "user").length;
    // 此轮新增工具结果位于请求末尾，历史消息不重复计入步骤。
    const previous = messages.findLastIndex((m) => m.role !== "tool");
    for (const message of messages.slice(previous + 1)) {
      const call = messages[previous]?.tool_calls?.find((c) => c.id === message.tool_call_id);
      record({
        type: "tool",
        turn,
        requestId,
        callId: message.tool_call_id,
        name: call?.function?.name,
        args: call?.function?.arguments,
        result: message.content,
      });
    }
    record({ type: "request", model, messages, tools, requestId, turn });
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
    const upstream = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + config.apiKey },
      body,
      redirect: "error",
      signal,
    });
    await forward(
      upstream,
      res,
      (event) => record({ ...event, requestId, turn, elapsedMs: Date.now() - start }),
      secrets,
    );
    completed++;
  }
  const server = createServer({ requestTimeout: 15000 }, (req, res) => {
    const task = handle(req, res)
      .catch((error) => {
        failed ??= failure(/^LIVE_[A-Z_]+$/.test(error.code) ? error.code : "LIVE_RELAY");
        try {
          record({ type: "failure", code: failed.code });
        } catch {
          failed = failure("LIVE_TRACE");
        }
        if (!res.headersSent) res.writeHead(400);
        res.end();
      })
      .finally(() => active.delete(task));
    active.add(task);
  });
  let drainDeadline = null;
  async function waitForActive(onTimeout) {
    if (!active.size) return;
    drainDeadline ??= Date.now() + drainTimeoutMs;
    const remaining = Math.max(0, drainDeadline - Date.now());
    let timer;
    try {
      await Promise.race([
        Promise.all(active),
        new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            if (onTimeout) onTimeout(reject);
            else resolve();
          }, remaining);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let code = null;
  try {
    const result = await fn({
      baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
      apiKey,
      record,
    });
    if (server.listening) server.close();
    await waitForActive((reject) => {
      // 先锁定超时错误码再 abort，避免 handle 捕获中止错误后覆盖根因。
      failed ??= failure("LIVE_DRAIN_TIMEOUT");
      controller.abort();
      reject(failed);
    });
    if (failed) throw failed;
    if (!completed || completed !== count) throw failure("LIVE_INCOMPLETE");

    return result;
  } catch (error) {
    code = failed?.code ?? (/^LIVE_[A-Z_]+$/.test(error?.code) ? error.code : "LIVE_FAILED");
    throw failure(code);
  } finally {
    controller.abort();
    if (server.listening) server.close();
    server.closeAllConnections();
    await waitForActive();
    record({
      type: "acceptance",
      ok: code === null,
      code,
      requests: completed,
      elapsedMs: Date.now() - started,
    });
  }
}
