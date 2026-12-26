/**
 * Tool bridge for CLI agents: serves the plugin's pi tools as an MCP server on
 * Zotero's local HTTP server (127.0.0.1:<httpServer.port>), so Claude Code,
 * Codex and Antigravity call exactly the same tools the built-in agent uses.
 *
 * Every CLI turn opens a "run" with a random token: POST /gloss/mcp/<token>.
 * Antigravity only reads MCP servers from its global config, so its plugin
 * points at one stable token that resolves to whichever agy run is active
 * (agy runs are serialized by the CLI engine).
 */
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { JsonObject } from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import { getPref, setPref } from "../../platform/config";
import type { Tool } from "../../integrations/common";
import {
  handleMcpPost,
  MCP_SERVER_NAME,
  normalizeInputSchema,
  type McpCallResult,
  type McpContent,
  type McpServerImpl,
  type McpToolDef,
} from "./protocol";

const PATH = "/gloss/mcp/:token";

function errorMessage(err: unknown): string {
  if (err !== null && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err);
}

export interface ToolCallInfo {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface BridgeRun {
  tools: Tool[];
  instructions?: string;
  signal?: AbortSignal;
  onToolStart?(call: ToolCallInfo): void;
  onToolEnd?(call: ToolCallInfo, result: AgentToolResult<unknown>, isError: boolean): void;
}

interface RunState extends BridgeRun {
  chain: Promise<unknown>;
  seq: number;
}

const runs = new Map<string, RunState>();
let agyRun: RunState | null = null;

function randomToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function serverPort(): number {
  return Number(Zotero.Prefs.get("httpServer.port")) || 23119;
}

export function mcpUrl(token: string): string {
  return `http://127.0.0.1:${serverPort()}/gloss/mcp/${token}`;
}

/** Stable token baked into the Antigravity plugin's MCP config. */
export function agyToken(): string {
  let t = getPref<string>("agyBridgeToken");
  if (!t || !/^agy-[0-9a-f]{32}$/.test(t)) {
    t = `agy-${randomToken()}`;
    setPref("agyBridgeToken", t);
  }
  return t;
}

export function openRun(run: BridgeRun): { token: string; url: string; close(): void } {
  const token = randomToken();
  runs.set(token, { ...run, chain: Promise.resolve(), seq: 0 });
  return { token, url: mcpUrl(token), close: () => void runs.delete(token) };
}

/** Route the agy plugin's stable endpoint to this run (null when the run ends). */
export function setAgyRun(run: BridgeRun | null): void {
  agyRun = run ? { ...run, chain: Promise.resolve(), seq: 0 } : null;
}

function resolveRun(token: string): RunState | null {
  if (token && token === getPref<string>("agyBridgeToken")) return agyRun;
  return runs.get(token) || null;
}

function toMcpTool(t: Tool): McpToolDef {
  return {
    name: t.name,
    title: t.label,
    description: t.description,
    inputSchema: normalizeInputSchema(t.parameters),
  };
}

function toMcpResult(r: AgentToolResult<unknown>, isError: boolean): McpCallResult {
  const content: McpContent[] = (r?.content || []).map((c) =>
    c.type === "image"
      ? { type: "image" as const, data: c.data, mimeType: c.mimeType }
      : { type: "text" as const, text: String(c.text ?? "") },
  );
  return {
    content: content.length ? content : [{ type: "text", text: "(no output)" }],
    ...(isError ? { isError: true } : {}),
  };
}

function serverFor(run: RunState | null): McpServerImpl {
  return {
    name: MCP_SERVER_NAME,
    version: String(__PLUGIN_VERSION__),
    instructions:
      run?.instructions ||
      "Tools of Gloss, the Zotero AI co-reader: the current paper, its annotations, the Zotero library, vision, web and academic search.",
    listTools: () => (run ? run.tools.map(toMcpTool) : []),
    hasTool: (name) => !!run?.tools.some((t) => t.name === name),
    async callTool(name, args, meta) {
      if (!run) throw new Error("No active Gloss session for this agent.");
      const tool = run.tools.find((t) => t.name === name);
      if (!tool) throw new Error(`Unknown tool: ${name}`);
      const toolUseId = meta.toolUseId || meta.rawMeta?.["claudecode/toolUseId"];
      const id = String(toolUseId || `mcp_${Date.now().toString(36)}_${++run.seq}`);
      const call: ToolCallInfo = { id, name, args };
      const exec = async (): Promise<McpCallResult> => {
        run.onToolStart?.(call);
        let result: AgentToolResult<unknown>;
        let isError = false;
        try {
          if (run.signal?.aborted) throw new Error("aborted");
          const prepared: unknown = tool.prepareArguments ? tool.prepareArguments(args) : args;
          const params: unknown = validateToolArguments(tool, {
            type: "toolCall",
            id,
            name,
            arguments: prepared as JsonObject,
          });
          result = await tool.execute(id, params, run.signal);
          isError = Boolean(result?.isError);
        } catch (e: unknown) {
          isError = true;
          result = {
            content: [{ type: "text", text: `Error: ${errorMessage(e)}` }],
            details: { error: true },
          };
        }
        run.onToolEnd?.(call, result, isError);
        return toMcpResult(result, isError);
      };
      if (tool.executionMode === "sequential") {
        const next = run.chain.then(exec, exec);
        run.chain = next.catch(() => undefined);
        return next;
      }
      return exec();
    },
  };
}

interface McpEndpointInstance {
  supportedMethods: string[];
  // Zotero 宿主接受 "*" 字符串，与 typings 中 string[] 声明存在差异。
  supportedDataTypes: string | string[];
  permitBookmarklet: boolean;
  init(
    req: ZoteroServerRequest,
  ): Promise<[number, string | Record<string, string>, string] | [number, string]>;
}

export function registerMcpEndpoint(): void {
  // 保持属性挂在 prototype 上，兼容 Zotero.Server.Endpoints 反射与实例化调用。
  class Endpoint {}
  const proto: McpEndpointInstance = {
    supportedMethods: ["GET", "POST", "DELETE"],
    supportedDataTypes: "*",
    permitBookmarklet: false,
    async init(req: ZoteroServerRequest) {
      const pathParams = req["pathParams"];
      const token =
        pathParams && typeof pathParams === "object" && "token" in pathParams
          ? String(pathParams["token"] || "")
          : "";
      const run = resolveRun(token);
      const savedAgyToken = getPref<string>("agyBridgeToken");
      const isAgy = !!token && !!savedAgyToken && token === savedAgyToken;
      if (!run && !isAgy) return [404, "text/plain", "Unknown or expired MCP session\n"];
      // Stateless server: no server-initiated SSE stream, nothing to terminate.
      if (req.method === "GET")
        return [405, { "Content-Type": "text/plain", Allow: "POST" }, "SSE stream not supported\n"];
      if (req.method === "DELETE") return [200, "text/plain", ""];
      const res = await handleMcpPost(req.data, serverFor(run));
      if (res.body === null) return [202, "text/plain", ""];
      return [res.status, "application/json", JSON.stringify(res.body)];
    },
  };
  Object.assign(Endpoint.prototype, proto);
  Zotero.Server.Endpoints[PATH] = Endpoint;
}

export function unregisterMcpEndpoint(): void {
  delete Zotero.Server.Endpoints[PATH];
  runs.clear();
  agyRun = null;
}
