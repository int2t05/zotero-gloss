import { test } from "node:test";
import assert from "node:assert/strict";
import {
  handleMcpPost,
  normalizeInputSchema,
  type JsonRpcErrorResponse,
  type JsonRpcResponse,
  type McpCallMeta,
  type McpHttpResponse,
  type McpServerImpl,
} from "../src/core/runtime/mcp/protocol.ts";

interface RecordedCall {
  name: string;
  args: Record<string, unknown>;
}

function asSingleResponse(res: McpHttpResponse): JsonRpcResponse {
  assert.ok(res.body !== null && !Array.isArray(res.body), "expected single JSON-RPC response");
  return res.body;
}

function expectResult(res: McpHttpResponse): Record<string, unknown> {
  const body = asSingleResponse(res);
  if (!("result" in body)) {
    assert.fail(`expected JSON-RPC result, got error: ${JSON.stringify(body.error)}`);
  }
  assert.ok(
    typeof body.result === "object" && body.result !== null && !Array.isArray(body.result),
    "expected object result",
  );
  return body.result as Record<string, unknown>;
}

function expectError(res: McpHttpResponse): JsonRpcErrorResponse["error"] {
  const body = asSingleResponse(res);
  if (!("error" in body)) {
    assert.fail(`expected JSON-RPC error, got result: ${JSON.stringify(body.result)}`);
  }
  return body.error;
}

function server(calls: RecordedCall[] = []): McpServerImpl {
  return {
    name: "zotero",
    version: "test",
    listTools: () => [
      {
        name: "paper_read",
        description: "Read pages",
        inputSchema: { type: "object", properties: { pages: { type: "string" } } },
      },
    ],
    async callTool(name, args) {
      calls.push({ name, args });
      if (args["fail"]) throw new Error("boom");
      return { content: [{ type: "text", text: `read ${args["pages"]}` }] };
    },
  };
}

test("initialize echoes a supported protocol version and falls back to the latest", async () => {
  const a = await handleMcpPost(
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
    server(),
  );
  assert.equal(a.status, 200);
  const aResult = expectResult(a);
  assert.equal(aResult["protocolVersion"], "2025-03-26");
  assert.deepEqual(aResult["serverInfo"], { name: "zotero", version: "test" });
  assert.ok(
    typeof aResult["capabilities"] === "object" &&
      aResult["capabilities"] !== null &&
      "tools" in aResult["capabilities"],
  );
  const b = await handleMcpPost(
    { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } },
    server(),
  );
  assert.equal(expectResult(b)["protocolVersion"], "2025-11-25");
});

test("notifications get 202 with no body", async () => {
  const r = await handleMcpPost({ jsonrpc: "2.0", method: "notifications/initialized" }, server());
  assert.deepEqual(r, { status: 202, body: null });
});

test("tools/list and tools/call", async () => {
  const calls: RecordedCall[] = [];
  const list = await handleMcpPost({ jsonrpc: "2.0", id: 3, method: "tools/list" }, server(calls));
  const listTools = expectResult(list)["tools"];
  assert.ok(Array.isArray(listTools));
  assert.equal((listTools[0] as { name?: unknown } | undefined)?.name, "paper_read");
  const call = await handleMcpPost(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "paper_read", arguments: { pages: "3-4" } },
    }),
    server(calls),
  );
  assert.deepEqual(expectResult(call), { content: [{ type: "text", text: "read 3-4" }] });
  assert.deepEqual(calls, [{ name: "paper_read", args: { pages: "3-4" } }]);
});

test("tool failures become isError results, unknown tools are protocol errors", async () => {
  const fail = await handleMcpPost(
    {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "paper_read", arguments: { fail: true } },
    },
    server(),
  );
  const failResult = expectResult(fail);
  assert.equal(failResult["isError"], true);
  const failContent = failResult["content"];
  assert.ok(Array.isArray(failContent));
  assert.match(String((failContent[0] as { text?: unknown } | undefined)?.text), /boom/);
  const unknown = await handleMcpPost(
    { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "nope" } },
    server(),
  );
  assert.equal(expectError(unknown).code, -32602);
});

test("unknown methods, bad JSON and batches", async () => {
  const m = await handleMcpPost({ jsonrpc: "2.0", id: 7, method: "server/discover" }, server());
  assert.equal(expectError(m).code, -32601);
  const bad = await handleMcpPost("{not json", server());
  assert.equal(bad.status, 400);
  const batch = await handleMcpPost(
    [
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 8, method: "ping" },
    ],
    server(),
  );
  assert.deepEqual(batch.body, [{ jsonrpc: "2.0", id: 8, result: {} }]);
});

test("normalizeInputSchema strips non-JSON keys and forces an object root", () => {
  const sym = Symbol("kind");
  const schema: Record<PropertyKey, unknown> = {
    type: "object",
    properties: { a: { type: "string" } },
    [sym]: "Object",
  };
  assert.deepEqual(normalizeInputSchema(schema), {
    type: "object",
    properties: { a: { type: "string" } },
  });
  assert.deepEqual(normalizeInputSchema({ type: "string" }), { type: "object", properties: {} });
  assert.deepEqual(normalizeInputSchema({ type: "object" }), { type: "object", properties: {} });
});

test("tools/call uses hasTool fast path and forwards _meta without provider-specific keys", async () => {
  let listCount = 0;
  let capturedMeta: McpCallMeta | null = null;
  const impl: McpServerImpl = {
    name: "zotero",
    version: "test",
    listTools() {
      listCount++;
      return [
        {
          name: "paper_read",
          description: "Read",
          inputSchema: { type: "object", properties: {} },
        },
      ];
    },
    hasTool: (name) => name === "paper_read",
    async callTool(_name, _args, meta) {
      capturedMeta = meta;
      return { content: [{ type: "text", text: "ok" }] };
    },
  };
  const okRes = await handleMcpPost(
    {
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "paper_read", arguments: {}, _meta: { "claudecode/toolUseId": "tu_123" } },
    },
    impl,
  );
  assert.equal(okRes.status, 200);
  assert.equal(listCount, 0);
  assert.deepEqual(capturedMeta, {
    requestId: 9,
    rawMeta: { "claudecode/toolUseId": "tu_123" },
  });

  const callIdRes = await handleMcpPost(
    {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "paper_read", arguments: {}, _meta: { callId: "call_456" } },
    },
    impl,
  );
  assert.equal(callIdRes.status, 200);
  assert.deepEqual(capturedMeta, {
    requestId: 11,
    toolUseId: "call_456",
    rawMeta: { callId: "call_456" },
  });

  const missRes = await handleMcpPost(
    { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "missing_tool" } },
    impl,
  );
  assert.equal(expectError(missRes).code, -32602);
  assert.equal(listCount, 0);
});
