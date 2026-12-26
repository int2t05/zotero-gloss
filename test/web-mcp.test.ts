import assert from "node:assert/strict";
import { it, afterEach, mock } from "node:test";
import { bundleAndImport } from "./helpers/stub-bundle.ts";
const config: typeof import("../src/core/platform/config.ts") = await bundleAndImport(
  "src/core/platform/config.ts",
);
const prefs = new Map<string, string>();
Object.assign(globalThis, {
  Zotero: {
    Prefs: {
      get: (key: string) => prefs.get(key),
      set: (key: string, value: string) => prefs.set(key, value),
    },
  },
});
afterEach(() => {
  prefs.clear();
  mock.restoreAll();
});
const server = {
  enabled: true,
  url: "https://mcp.test/api",
  headerName: "Authorization",
  headerValue: "Bearer private",
};
it("默认禁用，认证配置独立保存，拒绝危险配置和损坏的偏好", () => {
  const empty = { enabled: false, url: "", headerName: "", headerValue: "" };
  assert.deepEqual(config.getWebMcpConfig(), empty);
  config.saveWebMcpConfig(server);
  assert.deepEqual(config.getWebMcpConfig(), server);
  assert.doesNotMatch(JSON.stringify(config.getSettings()), /private/);
  for (const patch of [
    { url: "http://remote.test" },
    { url: "https://user:pass@example.com" },
    { url: "https://mcp.test/?token=private" },
    { url: "file:///a" },
    { headerName: "Cookie" },
    { headerValue: "Bearer x\nInjected: x" },
  ]) {
    assert.throws(() => config.saveWebMcpConfig({ ...server, ...patch }));
    assert.deepEqual(config.getWebMcpConfig(), server);
  }
  prefs.set("extensions.gloss.webMcp", JSON.stringify({ ...server, enabled: "false" }));
  assert.deepEqual(config.getWebMcpConfig(), empty);
  config.saveWebMcpConfig(empty);
  assert.equal(prefs.get("extensions.gloss.webMcp"), "");
});

const { buildTools }: typeof import("../src/core/integrations/index.ts") = await bundleAndImport(
  "src/core/integrations/index.ts",
  new Map([
    ["../runtime/llm", "module.exports = {};"],
    ["@earendil-works/pi-ai", "export const Type = new Proxy({}, { get: () => () => ({}) });"],
  ]),
);
function run(name: string, params: Record<string, unknown>, signal?: AbortSignal) {
  const tool = buildTools({
    paper: { libraryID: 1, itemKey: "paper" },
    sessionId: "session",
    lastUserText: () => "paper secret",
    currentModel: () => null,
    notify() {},
  }).find((t) => t.name === name);
  assert.ok(tool);
  return tool.execute("call", params, signal);
}
const initResult = {
  protocolVersion: "2025-11-25",
  serverInfo: { name: "test", version: "1" },
  capabilities: { tools: {} },
};
const toolsResult = {
  tools: [
    { name: "web_search", inputSchema: { type: "object" } },
    { name: "web_fetch", inputSchema: { type: "object" } },
  ],
};
const callResult = { content: [{ type: "text", text: "增强结果" }] };
function rpc(id: number, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}
it("注册中心只发联网参数，协商会话后消费分块 SSE，不等待断流", async () => {
  config.applyWebMcpDraft(server);
  const calls: RequestInit[] = [];
  mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    calls.push(init);
    const { id, method } = JSON.parse(String(init.body));
    if (method === "initialize")
      return Response.json(rpc(id, initResult), { headers: { "Mcp-Session-Id": "sid" } });
    if (!id) return new Response(null, { status: 202 });
    if (method === "tools/list") return Response.json(rpc(id, toolsResult));
    const bytes = new TextEncoder().encode(
      "data: " + JSON.stringify(rpc(id, callResult)) + "\r\n\r\n",
    );
    return new Response(
      new ReadableStream({
        start(c) {
          for (const b of bytes) c.enqueue(Uint8Array.of(b));
        },
      }),
      { headers: { "Content-Type": "text/event-stream; charset=utf-8" } },
    );
  });
  const result = await run("web_search", { query: "q", max_results: 4, extra: "paper secret" });
  assert.deepEqual(result.content, callResult.content);
  const messages = calls.filter((c) => c.method === "POST").map((c) => JSON.parse(String(c.body)));
  assert.deepEqual(
    messages.map((m) => m.method),
    ["initialize", "notifications/initialized", "tools/list", "tools/call"],
  );
  assert.deepEqual(messages[3].params, {
    name: "web_search",
    arguments: { query: "q", max_results: 4 },
  });
  assert.doesNotMatch(JSON.stringify(messages), /secret|private/);
  for (const [i, call] of calls.entries()) {
    const h = new Headers(call.headers);
    assert.equal(h.get("Authorization"), server.headerValue);
    assert.equal(call.redirect, "error");
    assert.equal(call.credentials, "omit");
    if (i) {
      assert.equal(h.get("Mcp-Session-Id"), "sid");
      assert.equal(h.get("MCP-Protocol-Version"), initResult.protocolVersion);
    }
  }
});

function legacy(endpoint: string) {
  const requests: string[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array>;
  function emit(type: string, data: string) {
    stream.enqueue(new TextEncoder().encode("event: " + type + "\ndata: " + data + "\n\n"));
  }
  mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push(url);
    if (url.startsWith("https://page.test")) return new Response("local");
    if (init.method === "GET")
      return new Response(
        new ReadableStream({
          start(c) {
            stream = c;
            emit("endpoint", endpoint);
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    if (url === server.url) return new Response(null, { status: 405 });
    const { id, method } = JSON.parse(String(init.body));
    if (id)
      emit(
        "message",
        JSON.stringify(
          rpc(
            id,
            method === "initialize"
              ? { ...initResult, protocolVersion: "2024-11-05" }
              : method === "tools/list"
                ? toolsResult
                : callResult,
          ),
        ),
      );
    return new Response(null, { status: 202 });
  });
  return requests;
}
it("旧 HTTP+SSE 只向同源 endpoint 发送消息", async () => {
  config.saveWebMcpConfig(server);
  const requests = legacy("/message?sid=123");
  assert.deepEqual(
    (await run("web_fetch", { url: "https://page.test/legacy" })).content,
    callResult.content,
  );
  assert.deepEqual(requests, [
    server.url,
    server.url,
    ...Array(4).fill("https://mcp.test/message?sid=123"),
  ]);
});
it("旧 SSE 拒绝跨源地址后直接免费抓取", async () => {
  config.saveWebMcpConfig(server);
  const requests = legacy("//other.test/message");
  const url = "https://page.test/cross";
  assert.match(JSON.stringify(await run("web_fetch", { url })), /local/);
  assert.deepEqual(requests, [server.url, server.url, url]);
});

for (const mode of ["default", "disabled", "protocol", "timeout", "echo"]) {
  it("仅走免费搜索并隔离认证头 " + mode, async (t) => {
    config.saveSettings(
      mode === "default"
        ? { apiKey: "paid" }
        : { apiKey: "paid", searchEngine: "deepseek", fetchEngine: "deepseek" },
    );
    if (mode !== "default")
      config.applyWebMcpDraft({
        ...server,
        enabled: mode !== "disabled",
        headerValue: mode === "echo" ? "Token private" : server.headerValue,
      });
    Object.assign(globalThis, {
      DOMParser: class {
        parseFromString() {
          return { querySelectorAll: () => [] };
        }
      },
    });
    const requests: string[] = [];
    if (mode === "timeout") t.mock.timers.enable({ apis: ["setTimeout"] });
    mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      requests.push(url);
      if (url !== server.url) {
        assert.equal(new Headers(init.headers).get("Authorization"), null);
        return new Response("");
      }
      if (mode === "timeout")
        return new Promise((_, reject) =>
          init.signal?.addEventListener("abort", () => reject(new Error("private"))),
        );
      if (mode === "protocol") return Response.json(rpc(999, initResult));
      const { id, method } = JSON.parse(String(init.body));
      if (!id) return new Response(null, { status: 202 });
      return Response.json(
        rpc(
          id,
          method === "initialize"
            ? initResult
            : method === "tools/list"
              ? toolsResult
              : { content: [{ type: "text", text: "private" }] },
        ),
      );
    });
    const outcome = run("web_search", { query: "q" });
    if (mode === "timeout") t.mock.timers.tick(16000);
    assert.match(JSON.stringify(await outcome), /duckduckgo/);
    assert.deepEqual(requests, [
      ...Array(mode === "default" || mode === "disabled" ? 0 : mode === "echo" ? 4 : 1).fill(
        server.url,
      ),
      "https://html.duckduckgo.com/html/",
      "https://www.bing.com/search?q=q",
    ]);
  });
}
it("取消立即中止，不再发送请求或回退", async () => {
  config.saveWebMcpConfig(server);
  const ctrl = new AbortController();
  const spy = mock.method(
    globalThis,
    "fetch",
    (_: string, init: RequestInit) =>
      new Promise((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(new Error("private"))),
      ),
  );
  const pending = run("web_search", { query: "q" }, ctrl.signal);
  ctrl.abort();
  await assert.rejects(pending, /已取消/);
  await assert.rejects(run("web_search", { query: "q" }, ctrl.signal), /已取消/);
  assert.equal(spy.mock.callCount(), 1);
});
it("拒绝嵌套联网参数，避免透传额外内容", async () => {
  config.saveWebMcpConfig(server);
  const spy = mock.method(globalThis, "fetch", () => {
    throw new Error("network");
  });
  await assert.rejects(run("web_search", { query: { paper: "secret" } }));
  await assert.rejects(run("web_fetch", { url: "https://page.test", offset: { paper: "secret" } }));
  assert.equal(spy.mock.callCount(), 0);
});
it("设置页不回显认证值，留空仅在地址与认证头均未改变时保留", () => {
  config.saveWebMcpConfig(server);
  const draft = config.getWebMcpDraft();
  assert.deepEqual(draft, { ...server, headerValue: "" });
  config.applyWebMcpDraft({ ...draft, enabled: false });
  assert.deepEqual(config.getWebMcpConfig(), { ...server, enabled: false });
  for (const patch of [{ url: "https://other.test" }, { headerName: "X-Api-Key" }]) {
    assert.throws(() => config.applyWebMcpDraft({ ...draft, ...patch }), /认证值/);
    assert.deepEqual(config.getWebMcpConfig(), { ...server, enabled: false });
  }
  config.applyWebMcpDraft({ ...draft, headerName: "" });
  assert.deepEqual(config.getWebMcpConfig(), { ...draft, headerName: "" });
});
it("含凭据的抓取目标和超长查询不得发出任何请求", async () => {
  config.saveWebMcpConfig(server);
  const spy = mock.method(globalThis, "fetch", async () => new Response("", { status: 400 }));
  await assert.rejects(run("web_fetch", { url: "https://user:pass@page.test" }), /凭据/);
  await assert.rejects(run("web_search", { query: "a".repeat(129) }), /搜索参数/);
  assert.equal(spy.mock.callCount(), 0);
});
it("增强已关闭时即使指定了付费抓取也只访问原始页面", async () => {
  config.saveSettings({ apiKey: "paid", fetchEngine: "deepseek" });
  config.saveWebMcpConfig({ ...server, enabled: false });
  const url = "https://page.test/disabled";
  const requests: string[] = [];
  mock.method(globalThis, "fetch", async (target: string) => {
    requests.push(target);
    return new Response("local");
  });
  await run("web_fetch", { url });
  assert.deepEqual(requests, [url]);
});
