import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import { stream } from "@earendil-works/pi-ai/api/openai-completions";
import { forward, redact, withLiveRelay } from "../scripts/smoke-live-relay.mjs";

const config = { apiKey: "private-key", model: "sample", baseUrl: "https://example.invalid/v1" };
test("pi streams through loopback and trace exposes only visible steps", async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "relay-"));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const localFetch = globalThis.fetch;
  let forwarded = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(String(url), config.baseUrl + "/chat/completions");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer private-key");
    forwarded = true;
    return new Response(
      'data: {"choices":[{"index":0,"delta":{"reasoning_content":"hidden","content":"可见"},"finish_reason":"stop"}],"usage":{"total_tokens":7}}\r\n\r\ndata: [DONE]\n\n',
      { headers: { "Content-Type": "text/event-stream" } },
    );
  });
  await withLiveRelay({ config, outDir }, "agent", async ({ baseUrl, apiKey, record }) => {
    const result = await stream(
      {
        api: "openai-completions",
        id: "sample",
        name: "sample",
        provider: "openai",
        baseUrl,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        reasoning: false,
        contextWindow: 8000,
        maxTokens: 1000,
      },
      normalizeContext({ messages: [{ role: "user", content: "读论文", timestamp: 0 }] }),
      { apiKey, fetch: localFetch, maxRetries: 0 },
    ).result();
    assert.equal(result.stopReason, "stop");
    record({
      type: "result",
      answer: "<think>hidden</think>private-key " + apiKey,
      headers: { x: "hidden" },
    });
    assert.ok(!readFileSync(join(outDir, "trace.jsonl"), "utf8").includes(apiKey));
  });
  assert.ok(forwarded);
  const file = join(outDir, "trace.jsonl");
  const trace = readFileSync(file, "utf8");
  assert.doesNotMatch(trace, /hidden|private-key/);
  assert.match(trace, /可见/);
  assert.match(trace, /total_tokens/);
  const args = ["scripts/smoke-trace.mjs", "--file", file];
  assert.doesNotMatch(execFileSync(process.execPath, args, { encoding: "utf8" }), /读论文/);
  assert.match(
    execFileSync(process.execPath, [...args, "--step", "1"], { encoding: "utf8" }),
    /读论文/,
  );
});
test("默认网络调用拒绝越界工具，错误和密钥不写入 trace", async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "relay-"));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const send = globalThis.fetch;
  const upstream = t.mock.method(globalThis, "fetch", () => {
    throw Error("不应访问网关");
  });
  await assert.rejects(
    withLiveRelay({ config, outDir }, "agent", async ({ baseUrl, apiKey }) => {
      const request = {
        method: "POST",
        body: JSON.stringify({
          model: "sample",
          messages: [],
          stream: true,
          tools: [{ type: "function", function: { name: "web_fetch" } }],
        }),
      };
      assert.equal((await send(baseUrl + "/chat/completions", request)).status, 403);
      assert.equal(
        (
          await send(baseUrl + "/chat/completions", {
            ...request,
            headers: { Authorization: "Bearer " + apiKey },
          })
        ).status,
        400,
      );
    }),
    /LIVE_REQUEST/,
  );
  assert.equal(upstream.mock.callCount(), 0);
  assert.doesNotMatch(readFileSync(join(outDir, "trace.jsonl"), "utf8"), /private-key|web_fetch/);
});

test("转发未完成时验收必须失败且不能留下成功记录", async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "relay-"));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  await assert.rejects(
    withLiveRelay({ config, outDir }, "agent", async () => true),
    /LIVE_INCOMPLETE/,
  );
  const lines = readFileSync(join(outDir, "trace.jsonl"), "utf8").trim().split("\n");
  const last = JSON.parse(lines.at(-1) ?? "{}");
  assert.equal(last.type, "acceptance");
  assert.equal(last.ok, false);
  assert.equal(last.code, "LIVE_INCOMPLETE");
});

test("宿主超时会先终止未完成的转发，最后一条是失败验收", async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "relay-"));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const send = globalThis.fetch;
  let notify!: () => void;
  const ready = new Promise<void>((resolve) => {
    notify = resolve;
  });
  t.mock.method(
    globalThis,
    "fetch",
    (_: string, options: RequestInit) =>
      new Promise((_, reject) => {
        options.signal?.addEventListener("abort", () => reject(Error("stopped")), { once: true });
        notify();
      }),
  );
  await assert.rejects(
    withLiveRelay({ config, outDir }, "agent", async ({ apiKey, baseUrl }) => {
      void send(baseUrl + "/chat/completions", {
        method: "POST",
        headers: { Authorization: "Bearer " + apiKey },
        body: JSON.stringify({
          model: "sample",
          stream: true,
          messages: [{ role: "user", content: "sample" }],
        }),
      }).catch(() => {});
      await ready;
      throw Object.assign(Error("timeout"), { code: "LIVE_HOST" });
    }),
    /LIVE_HOST/,
  );
  const last = JSON.parse(
    readFileSync(join(outDir, "trace.jsonl"), "utf8").trim().split("\n").at(-1) ?? "{}",
  );
  assert.equal(last.type, "acceptance");
  assert.equal(last.code, "LIVE_HOST");
});

test("宿主返回后仍有在途请求时按收尾超时终止并保留错误码", async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "relay-"));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const send = globalThis.fetch;
  let notifyStarted!: () => void;
  let aborted = false;
  const started = new Promise<void>((resolve) => {
    notifyStarted = resolve;
  });
  t.mock.method(
    globalThis,
    "fetch",
    (_: string, options: RequestInit) =>
      new Promise((_, reject) => {
        options.signal?.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(Error("aborted"));
          },
          { once: true },
        );
        notifyStarted();
      }),
  );
  const t0 = Date.now();
  await assert.rejects(
    withLiveRelay({ config, outDir, drainTimeoutMs: 60 }, "agent", async ({ apiKey, baseUrl }) => {
      void send(baseUrl + "/chat/completions", {
        method: "POST",
        headers: { Authorization: "Bearer " + apiKey },
        body: JSON.stringify({
          model: "sample",
          stream: true,
          messages: [{ role: "user", content: "hang" }],
        }),
      }).catch(() => {});
      await started;
      return "done";
    }),
    /LIVE_DRAIN_TIMEOUT/,
  );
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(aborted, true);
  const last = JSON.parse(
    readFileSync(join(outDir, "trace.jsonl"), "utf8").trim().split("\n").at(-1) ?? "{}",
  );
  assert.equal(last.type, "acceptance");
  assert.equal(last.ok, false);
  assert.equal(last.code, "LIVE_DRAIN_TIMEOUT");
});

test("withLiveRelay 拒绝超限 drainTimeoutMs 且不响应 abort 时仍按收尾上限退出", async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "relay-"));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  await assert.rejects(
    withLiveRelay({ config, outDir, drainTimeoutMs: 2_147_483_648 }, "agent", async () => "done"),
    /LIVE_CONFIG/,
  );

  const send = globalThis.fetch;
  let notifyStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    notifyStarted = resolve;
  });
  // 模拟完全忽略 abort 信号的上游请求，验证 finally 不会无限挂起。
  t.mock.method(globalThis, "fetch", () => {
    notifyStarted();
    return new Promise(() => {});
  });
  const t0 = Date.now();
  await assert.rejects(
    withLiveRelay({ config, outDir, drainTimeoutMs: 60 }, "agent", async ({ apiKey, baseUrl }) => {
      void send(baseUrl + "/chat/completions", {
        method: "POST",
        headers: { Authorization: "Bearer " + apiKey },
        body: JSON.stringify({
          model: "sample",
          stream: true,
          messages: [{ role: "user", content: "stuck" }],
        }),
      }).catch(() => {});
      await started;
      return "done";
    }),
    /LIVE_DRAIN_TIMEOUT/,
  );
  assert.ok(Date.now() - t0 < 2000);
  const last = JSON.parse(
    readFileSync(join(outDir, "trace.jsonl"), "utf8").trim().split("\n").at(-1) ?? "{}",
  );
  assert.equal(last.type, "acceptance");
  assert.equal(last.ok, false);
  assert.equal(last.code, "LIVE_DRAIN_TIMEOUT");
});

test("redact 保留非敏感诊断键并剔除凭据、思考过程与错误正文", () => {
  const parsed = JSON.parse(
    redact(
      {
        errorCode: "LIVE_STREAM",
        error_code: "E_TIMEOUT",
        errorCount: 2,
        isError: false,
        total_tokens: 42,
        error: "raw upstream body",
        errors: ["detail"],
        errorMessage: "boom",
        error_body: "secret trace",
        errorDetails: { x: 1 },
        error_description: "oauth detail",
        errorText: "text body",
        error_text: "text body 2",
        errorMsg: "msg body",
        errorInfo: "info body",
        errorStack: "stack trace",
        lastError: "prev error",
        upstreamError: "upstream detail",
        reasoning_content: "chain",
        thinking: "hidden",
        thought: "hidden",
        signature: "sig",
        header: { a: "1" },
        headers: { authorization: "Bearer abc" },
        authorization: "Bearer xyz",
        apiKey: "k1",
        api_key: "k2",
        password: "pw",
        secret: "sc",
        token: "tk",
        note: "<think>inner</think>ok Bearer abc123 raw-secret",
      },
      ["raw-secret"],
    ),
  );
  assert.equal(parsed.errorCode, "LIVE_STREAM");
  assert.equal(parsed.error_code, "E_TIMEOUT");
  assert.equal(parsed.errorCount, 2);
  assert.equal(parsed.isError, false);
  assert.equal(parsed.total_tokens, 42);
  assert.equal(parsed.note, "ok [redacted] [redacted]");
  for (const key of [
    "error",
    "errors",
    "errorMessage",
    "error_body",
    "errorDetails",
    "error_description",
    "errorText",
    "error_text",
    "errorMsg",
    "errorInfo",
    "errorStack",
    "lastError",
    "upstreamError",
    "reasoning_content",
    "thinking",
    "thought",
    "signature",
    "header",
    "headers",
    "authorization",
    "apiKey",
    "api_key",
    "password",
    "secret",
    "token",
  ]) {
    assert.equal(key in parsed, false, `敏感键 ${key} 应被剔除`);
  }
});

test("forward 仅允许有效响应对象或显式 null，拒绝 undefined 静默丢流", async () => {
  const makeResponse = () =>
    new Response(
      'data: {"choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "Content-Type": "text/event-stream" } },
    );
  const events: Record<string, unknown>[] = [];
  await assert.rejects(
    forward(makeResponse(), undefined as unknown as null, (e) => events.push(e), []),
    /LIVE_RELAY/,
  );
  await assert.rejects(
    forward(makeResponse(), {} as never, (e) => events.push(e), []),
    /LIVE_RELAY/,
  );
  assert.equal(events.length, 0);

  await forward(makeResponse(), null, (e) => events.push(e), []);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.["answer"], "hi");

  const calls: string[] = [];
  const sink = {
    writeHead(status: number, headers: Record<string, string>) {
      calls.push(`head:${status}:${headers["content-type"]}`);
    },
    write(chunk: string) {
      calls.push(`write:${chunk}`);
    },
    end(chunk?: string) {
      calls.push(`end:${chunk ?? ""}`);
    },
  };
  await forward(makeResponse(), sink, (e) => events.push(e), []);
  assert.equal(calls[0], "head:200:text/event-stream");
  assert.match(calls[1] ?? "", /^write:data: /);
  assert.equal(calls[2], "end:data: [DONE]\n\n");
  assert.equal(events.length, 2);
});
