/**
 * Line parsers for the JSONL streams of the supported CLI agents, normalized to
 * one small event vocabulary. Pure (no Zotero globals) and unit tested against
 * recorded CLI output in test/fixtures.
 *
 * Calls to the plugin's own MCP server ("zotero") are skipped here: the MCP
 * bridge executes those and reports them with full results, identically for
 * every CLI.
 */

import { MCP_SERVER_NAME } from "../mcp/protocol.ts";

export type CliEvent =
  | { type: "session"; id: string }
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "tool_start"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_end"; id: string; name: string; output: string; isError: boolean }
  | { type: "notice"; message: string }
  | { type: "done"; ok: boolean; error?: string };

export interface CliParser {
  /** Feed one stdout line; returns the events it produced. */
  line(line: string): CliEvent[];
}

// 自有 MCP 服务调用统一由桥接层执行并上报，避免解析器重复输出。

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): JsonRecord {
  return isRecord(value) ? value : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parseJson(line: string): JsonRecord | null {
  const t = line.trim();
  if (!t || (t[0] !== "{" && t[0] !== "[")) return null;
  try {
    const parsed: unknown = JSON.parse(t);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c: unknown) => (isRecord(c) && c["type"] === "text" ? asString(c["text"]) : ""))
    .filter(Boolean)
    .join("\n");
}

// ---------------------------------------------------------------------------
// Claude Code: claude -p --output-format stream-json --verbose --include-partial-messages

export function claudeParser(): CliParser {
  const streamed = new Set<string>(); // message ids that arrived as partial deltas
  let currentMsg = "";
  const nativeTools = new Map<string, string>();
  return {
    line(line) {
      const d = parseJson(line);
      if (!d) return [];
      const out: CliEvent[] = [];
      switch (d["type"]) {
        case "system":
          if (d["subtype"] === "init" && d["session_id"])
            out.push({ type: "session", id: String(d["session_id"]) });
          break;
        case "stream_event": {
          const e = asRecord(d["event"]);
          if (e["type"] === "message_start") {
            const msg = asRecord(e["message"]);
            currentMsg = asString(msg["id"]);
            if (currentMsg) streamed.add(currentMsg);
          } else if (e["type"] === "content_block_delta") {
            const delta = asRecord(e["delta"]);
            if (delta["type"] === "text_delta" && delta["text"])
              out.push({ type: "text", delta: asString(delta["text"]) });
            else if (delta["type"] === "thinking_delta" && delta["thinking"])
              out.push({ type: "thinking", delta: asString(delta["thinking"]) });
          }
          break;
        }
        case "assistant": {
          const msg = asRecord(d["message"]);
          const blocks = Array.isArray(msg["content"]) ? msg["content"] : [];
          const msgId = asString(msg["id"]);
          const hadDeltas = Boolean(msgId && streamed.has(msgId));
          for (const raw of blocks) {
            const b = asRecord(raw);
            if (!hadDeltas && b["type"] === "text" && b["text"])
              out.push({ type: "text", delta: asString(b["text"]) });
            if (!hadDeltas && b["type"] === "thinking" && b["thinking"])
              out.push({ type: "thinking", delta: asString(b["thinking"]) });
            const toolName = b["name"];
            if (
              b["type"] === "tool_use" &&
              typeof toolName === "string" &&
              !toolName.startsWith(`mcp__${MCP_SERVER_NAME}__`)
            ) {
              const toolId = String(b["id"] ?? "");
              nativeTools.set(toolId, toolName);
              out.push({
                type: "tool_start",
                id: toolId,
                name: toolName,
                args: asRecord(b["input"]),
              });
            }
          }
          break;
        }
        case "user": {
          const msg = asRecord(d["message"]);
          const blocks = Array.isArray(msg["content"]) ? msg["content"] : [];
          for (const raw of blocks) {
            const b = asRecord(raw);
            const rawToolUseId = b["tool_use_id"];
            const toolUseId =
              typeof rawToolUseId === "string" || typeof rawToolUseId === "number"
                ? String(rawToolUseId)
                : "";
            const toolName = nativeTools.get(toolUseId);
            if (b["type"] === "tool_result" && toolName !== undefined) {
              out.push({
                type: "tool_end",
                id: toolUseId,
                name: toolName,
                output: textOf(b["content"]),
                isError: Boolean(b["is_error"]),
              });
              nativeTools.delete(toolUseId);
            }
          }
          break;
        }
        case "result": {
          const ok = d["subtype"] === "success" && !d["is_error"];
          const errors = Array.isArray(d["errors"]) ? d["errors"].join("; ") : "";
          const err = ok
            ? undefined
            : String(d["result"] || errors || d["subtype"] || "Claude Code 运行失败");
          out.push({ type: "done", ok, ...(err ? { error: err } : {}) });
          break;
        }
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// Codex: codex exec --json

export function codexParser(): CliParser {
  let wroteText = false;
  let lastError = "";
  return {
    line(line) {
      const d = parseJson(line);
      if (!d) return [];
      const out: CliEvent[] = [];
      const item = asRecord(d["item"]);
      switch (d["type"]) {
        case "thread.started":
          if (d["thread_id"]) out.push({ type: "session", id: String(d["thread_id"]) });
          break;
        case "item.started":
        case "item.completed": {
          const done = d["type"] === "item.completed";
          const itemId = String(item["id"] ?? "");
          if (item["type"] === "agent_message" && done && item["text"]) {
            out.push({
              type: "text",
              delta: (wroteText ? "\n\n" : "") + asString(item["text"]),
            });
            wroteText = true;
          } else if (item["type"] === "reasoning" && done && item["text"]) {
            out.push({ type: "thinking", delta: asString(item["text"]) + "\n" });
          } else if (item["type"] === "command_execution") {
            if (!done)
              out.push({
                type: "tool_start",
                id: itemId,
                name: "shell",
                args: { command: item["command"] },
              });
            else
              out.push({
                type: "tool_end",
                id: itemId,
                name: "shell",
                output: String(item["aggregated_output"] ?? ""),
                isError:
                  typeof item["exit_code"] === "number"
                    ? item["exit_code"] !== 0
                    : item["status"] === "failed",
              });
          } else if (item["type"] === "mcp_tool_call" && item["server"] !== MCP_SERVER_NAME) {
            const name = `${String(item["server"])}.${String(item["tool"])}`;
            if (!done)
              out.push({
                type: "tool_start",
                id: itemId,
                name,
                args: asRecord(item["arguments"]),
              });
            else {
              const itemErr = item["error"];
              const errMsg = isRecord(itemErr) ? itemErr["message"] || itemErr : itemErr;
              const res = asRecord(item["result"]);
              out.push({
                type: "tool_end",
                id: itemId,
                name,
                output: itemErr ? String(errMsg) : textOf(res["content"]),
                isError: Boolean(itemErr),
              });
            }
          } else if (item["type"] === "web_search") {
            if (!done)
              out.push({
                type: "tool_start",
                id: itemId,
                name: "web_search",
                args: { query: item["query"] },
              });
            else
              out.push({
                type: "tool_end",
                id: itemId,
                name: "web_search",
                output: "",
                isError: false,
              });
          }
          // "error" items are config warnings; todo_list / file_change are not relevant here.
          break;
        }
        case "error":
          lastError = String(d["message"] || "");
          break;
        case "turn.completed":
          out.push({ type: "done", ok: true });
          break;
        case "turn.failed": {
          const err = asRecord(d["error"]);
          out.push({
            type: "done",
            ok: false,
            error: String(err["message"] || lastError || "Codex 运行失败"),
          });
          break;
        }
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// Antigravity: agy -p --output-format stream-json

export function agyParser(): CliParser {
  let lastTextStep: unknown = -1;
  let wroteText = false;
  return {
    line(line) {
      const d = parseJson(line);
      if (!d) return [];
      const out: CliEvent[] = [];
      switch (d["event"]) {
        case "init":
          if (d["conversation_id"]) out.push({ type: "session", id: String(d["conversation_id"]) });
          break;
        case "step_update": {
          const s = asRecord(d["step_update"]);
          if (s["thinking_delta"])
            out.push({ type: "thinking", delta: String(s["thinking_delta"]) });
          if (s["step_type"] === "agent_response" && s["text_delta"]) {
            const sep = wroteText && s["step_index"] !== lastTextStep ? "\n\n" : "";
            lastTextStep = s["step_index"];
            wroteText = true;
            out.push({ type: "text", delta: sep + String(s["text_delta"]) });
          }
          break;
        }
        case "error": {
          const err = asRecord(d["error"]);
          out.push({
            type: "notice",
            message: String(err["message"] || d["message"] || "agy error"),
          });
          break;
        }
        case "result": {
          const r = asRecord(d["result"]);
          const ok = String(r["status"] || "").toUpperCase() === "SUCCESS";
          out.push({
            type: "done",
            ok,
            ...(ok
              ? {}
              : { error: String(r["error"] || r["response"] || r["status"] || "agy 运行失败") }),
          });
          break;
        }
      }
      return out;
    },
  };
}

/** Split a growing stdout buffer into complete lines. */
export class LineSplitter {
  private buf = "";
  push(chunk: string): string[] {
    this.buf += chunk;
    const parts = this.buf.split(/\r?\n/);
    this.buf = parts.pop() || "";
    return parts;
  }
  flush(): string[] {
    const rest = this.buf;
    this.buf = "";
    return rest.trim() ? [rest] : [];
  }
}
