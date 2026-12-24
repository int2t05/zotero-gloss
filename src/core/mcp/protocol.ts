/**
 * Minimal MCP (Model Context Protocol) server core: stateless JSON-RPC over the
 * "streamable HTTP" transport, answering with plain JSON (no SSE). Pure module —
 * no Zotero globals — so it can be unit tested under Node and reused by the
 * Zotero HTTP endpoint that lets CLI agents (Claude Code, Codex, agy) call the
 * plugin's tools.
 */

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
/** 插件自有 MCP 服务名唯一真相源，供 bridge、CLI parser、provider、workspace 与系统提示词共用。 */
export const MCP_SERVER_NAME = "zotero";

export interface McpToolDef {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, any>;
}

export type McpContent =
  { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export interface McpCallResult {
  content: McpContent[];
  isError?: boolean;
}

export interface McpCallMeta {
  requestId: string | number;
  toolUseId?: string;
  /** 透传客户端 `_meta`，由适配器层自行解析私有字段。 */
  rawMeta?: Record<string, unknown>;
}

export interface McpServerImpl {
  name: string;
  version: string;
  instructions?: string;
  listTools(): McpToolDef[];
  /** 可选快路径：避免每次 tools/call 都全量构造 listTools() 与 JSON Schema。 */
  hasTool?(name: string): boolean;
  callTool(name: string, args: Record<string, any>, meta: McpCallMeta): Promise<McpCallResult>;
}

export interface McpHttpResponse {
  status: number;
  /** JSON body, or null for 202 Accepted (notifications only). */
  body: any | null;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: any;
}

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

function rpcError(id: any, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function rpcResult(id: any, result: any) {
  return { jsonrpc: "2.0", id, result };
}

/** Make a JSON Schema safe for MCP clients: plain JSON, object root. */
export function normalizeInputSchema(schema: any): Record<string, any> {
  const plain = schema ? JSON.parse(JSON.stringify(schema)) : {};
  if (plain.type !== "object") return { type: "object", properties: {} };
  if (!plain.properties) plain.properties = {};
  return plain;
}

async function handleOne(msg: any, impl: McpServerImpl): Promise<any | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return rpcError(msg?.id, INVALID_REQUEST, "Invalid JSON-RPC request");
  }
  const req = msg as JsonRpcRequest;
  const isNotification = req.id === undefined || req.id === null;
  if (isNotification) return null; // notifications/initialized, cancelled, …: nothing to answer
  const id = req.id as string | number;
  try {
    switch (req.method) {
      case "initialize": {
        const wanted = req.params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(wanted)
          ? wanted
          : LATEST_PROTOCOL_VERSION;
        return rpcResult(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: impl.name, version: impl.version },
          ...(impl.instructions ? { instructions: impl.instructions } : {}),
        });
      }
      case "ping":
        return rpcResult(id, {});
      case "tools/list":
        return rpcResult(id, { tools: impl.listTools() });
      case "tools/call": {
        const name = req.params?.name;
        if (typeof name !== "string")
          return rpcError(id, INVALID_PARAMS, "tools/call needs a tool name");
        const exists = impl.hasTool
          ? impl.hasTool(name)
          : impl.listTools().some((t) => t.name === name);
        if (!exists) return rpcError(id, INVALID_PARAMS, `Unknown tool: ${name}`);
        const args =
          req.params?.arguments && typeof req.params.arguments === "object"
            ? req.params.arguments
            : {};
        const rawMeta =
          req.params?._meta && typeof req.params._meta === "object" ? req.params._meta : undefined;
        const rawToolUseId = rawMeta?.callId;
        const meta: McpCallMeta = {
          requestId: id,
          ...(rawToolUseId ? { toolUseId: String(rawToolUseId) } : {}),
          ...(rawMeta ? { rawMeta } : {}),
        };
        try {
          return rpcResult(id, await impl.callTool(name, args, meta));
        } catch (e: any) {
          // Tool failures are results the model should see, not protocol errors.
          return rpcResult(id, {
            content: [{ type: "text", text: `Error: ${e?.message || e}` }],
            isError: true,
          });
        }
      }
      case "resources/list":
        return rpcResult(id, { resources: [] });
      case "resources/templates/list":
        return rpcResult(id, { resourceTemplates: [] });
      case "prompts/list":
        return rpcResult(id, { prompts: [] });
      case "logging/setLevel":
        return rpcResult(id, {});
      default:
        return rpcError(id, METHOD_NOT_FOUND, `Method not found: ${req.method}`);
    }
  } catch (e: any) {
    return rpcError(id, INTERNAL_ERROR, String(e?.message || e));
  }
}

/** Handle one HTTP POST body (already parsed JSON, or a raw string). */
export async function handleMcpPost(body: any, impl: McpServerImpl): Promise<McpHttpResponse> {
  let parsed = body;
  if (typeof body === "string") {
    try {
      parsed = JSON.parse(body);
    } catch {
      return { status: 400, body: rpcError(null, PARSE_ERROR, "Parse error") };
    }
  }
  if (Array.isArray(parsed)) {
    if (!parsed.length)
      return { status: 400, body: rpcError(null, INVALID_REQUEST, "Empty batch") };
    const out = (await Promise.all(parsed.map((m) => handleOne(m, impl)))).filter(
      (r) => r !== null,
    );
    return out.length ? { status: 200, body: out } : { status: 202, body: null };
  }
  const res = await handleOne(parsed, impl);
  return res === null ? { status: 202, body: null } : { status: 200, body: res };
}
