import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import { stream } from "@earendil-works/pi-ai/api/openai-completions";
import { withLiveRelay } from "../scripts/smoke-live-relay.mjs";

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
