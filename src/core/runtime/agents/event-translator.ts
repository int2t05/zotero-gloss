/**
 * 纯事件翻译状态机：将 CLI JSONL 事件（`CliEvent`）与 MCP bridge 工具回调
 * 翻译为 pi `AgentEvent` 序列，并维护交错文本/思考/工具调用的消息切分与配对。
 * 不依赖 Zotero 全局或任何 I/O，便于直接进行单元测试。
 */
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type {
  AssistantMessage,
  ImageContent,
  JsonObject,
  JsonValue,
  TextContent,
  ToolCall,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import type { ToolCallInfo } from "../mcp/bridge";
import type { CliEvent } from "./parsers";

const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export interface CliEventTranslatorOptions {
  provider: string;
  modelId: string;
  pendingToolCalls?: Set<string>;
  now?: () => number;
}

export class CliEventTranslator {
  private readonly provider: string;
  private readonly modelId: string;
  private readonly pending: Set<string>;
  private readonly now: () => number;
  private readonly results = new Map<string, ToolResultMessage>();
  private cur: AssistantMessage | null = null;

  constructor(opts: CliEventTranslatorOptions) {
    this.provider = opts.provider;
    this.modelId = opts.modelId;
    this.pending = opts.pendingToolCalls ?? new Set<string>();
    this.now = opts.now ?? Date.now;
  }

  private newAssistant(): AssistantMessage {
    return {
      role: "assistant",
      content: [],
      api: "cli",
      provider: this.provider,
      model: this.modelId,
      usage: { ...ZERO_USAGE, cost: { ...ZERO_USAGE.cost } },
      stopReason: "stop",
      timestamp: this.now(),
    };
  }

  /** 开启一轮对话；传入 `userMsg` 时同步产生用户消息的 start/end 事件。 */
  start(userMsg?: AgentMessage): AgentEvent[] {
    const out: AgentEvent[] = [{ type: "agent_start" }];
    if (userMsg) {
      out.push({ type: "message_start", message: userMsg });
      out.push({ type: "message_end", message: userMsg });
    }
    this.cur = this.newAssistant();
    out.push({ type: "message_start", message: this.cur });
    return out;
  }

  /** 处理一条归一化的 CLI 流事件。 */
  handleCliEvent(e: CliEvent): AgentEvent[] {
    if (e.type === "text") return this.appendBlock("text", e.delta);
    if (e.type === "thinking") return this.appendBlock("thinking", e.delta);
    if (e.type === "tool_start") return this.toolStart({ id: e.id, name: e.name, args: e.args });
    if (e.type === "tool_end") {
      return this.toolEnd(
        { id: e.id, name: e.name, args: {} },
        [{ type: "text", text: e.output || "(no output)" }],
        { native: true },
        e.isError,
      );
    }
    if (e.type === "notice") {
      const msg = e.message.trim();
      if (!msg) return [];
      return this.appendBlock("text", `\n\n> **提示：** ${msg}\n\n`);
    }
    return [];
  }

  /** 记录一次工具调用开始。 */
  toolStart(call: ToolCallInfo): AgentEvent[] {
    const cur = this.ensureCur();
    cur.content.push({
      type: "toolCall",
      id: call.id,
      name: call.name,
      arguments: (call.args || {}) as JsonObject,
    });
    this.pending.add(call.id);
    return [
      {
        type: "tool_execution_start",
        toolCallId: call.id,
        toolName: call.name,
        args: call.args,
      },
      { type: "message_update", message: cur } as AgentEvent,
    ];
  }

  /** 记录一次工具调用结束；若当前消息内全部工具均已返回则立即切分提交。 */
  toolEnd(
    call: ToolCallInfo,
    content: (TextContent | ImageContent)[],
    details: unknown,
    isError: boolean,
  ): AgentEvent[] {
    const cur = this.ensureCur();
    this.pending.delete(call.id);
    this.results.set(call.id, {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content,
      details: details as JsonValue,
      isError,
      timestamp: this.now(),
    });
    const out: AgentEvent[] = [
      {
        type: "tool_execution_end",
        toolCallId: call.id,
        toolName: call.name,
        result: { content, details },
        isError,
      },
    ];
    const calls = cur.content.filter((c): c is ToolCall => c.type === "toolCall");
    if (calls.length && calls.every((c) => this.results.has(c.id))) {
      out.push(...this.flush());
    } else {
      out.push({ type: "message_update", message: cur } as AgentEvent);
    }
    return out;
  }

  /** 结束当前轮次，补齐未返回的工具结果并按取消/错误状态收尾。 */
  finish(outcome: { aborted?: boolean; error?: string } = {}): AgentEvent[] {
    const aborted = Boolean(outcome.aborted);
    const error = outcome.error;
    const out: AgentEvent[] = [];
    const cur = this.ensureCur();

    for (const id of [...this.pending]) {
      const call = cur.content.find((c): c is ToolCall => c.type === "toolCall" && c.id === id);
      if (call) {
        this.results.set(id, {
          role: "toolResult",
          toolCallId: id,
          toolName: call.name,
          content: [{ type: "text", text: aborted ? "aborted" : "no result" }],
          details: {},
          isError: true,
          timestamp: this.now(),
        });
      }
      this.pending.delete(id);
    }

    if (aborted || error) {
      // 保留部分文本到失败消息中；若有未提交的工具调用则先独立落盘。
      if (cur.content.some((c) => c.type === "toolCall")) {
        out.push(...this.flush());
      }
      const tail = this.ensureCur();
      tail.stopReason = aborted ? "aborted" : "error";
      if (error) tail.errorMessage = error;
    }

    const finalMsg = this.ensureCur();
    if (finalMsg.content.length || finalMsg.stopReason !== "stop") {
      out.push(...this.emitMessageEndWithResults(finalMsg));
    }

    this.cur = null;
    out.push({ type: "agent_end", messages: [] });
    return out;
  }

  private ensureCur(): AssistantMessage {
    if (!this.cur) this.cur = this.newAssistant();
    return this.cur;
  }

  private appendBlock(type: "text" | "thinking", delta: string): AgentEvent[] {
    if (!delta) return [];
    const out: AgentEvent[] = [];
    if (this.ensureCur().content.some((c) => c.type === "toolCall")) {
      out.push(...this.flush());
    }
    const cur = this.ensureCur();
    // 新消息不保留解析器插在两段消息之间的前导空白。
    const text = cur.content.length ? delta : delta.replace(/^\s+/, "");
    if (!text) return out;
    const last = cur.content[cur.content.length - 1];
    if (last && last.type === "text" && type === "text") {
      last.text += text;
    } else if (last && last.type === "thinking" && type === "thinking") {
      last.thinking += text;
    } else {
      cur.content.push(
        type === "text" ? { type: "text", text } : { type: "thinking", thinking: text },
      );
    }
    out.push({ type: "message_update", message: cur } as AgentEvent);
    return out;
  }

  private emitMessageEndWithResults(message: AssistantMessage): AgentEvent[] {
    const out: AgentEvent[] = [{ type: "message_end", message }];
    for (const c of message.content.filter((x): x is ToolCall => x.type === "toolCall")) {
      const r = this.results.get(c.id);
      if (r) {
        out.push({ type: "message_end", message: r });
        this.results.delete(c.id);
      }
    }
    out.push({ type: "turn_end", message, toolResults: [] });
    return out;
  }

  /** 提交当前 assistant 消息及已完成的工具结果，并开启下一条消息。 */
  private flush(): AgentEvent[] {
    const out: AgentEvent[] = [];
    const cur = this.ensureCur();
    if (cur.content.length) {
      if (cur.content.some((c) => c.type === "toolCall")) cur.stopReason = "toolUse";
      out.push(...this.emitMessageEndWithResults(cur));
    }
    this.cur = this.newAssistant();
    out.push({ type: "message_start", message: this.cur });
    return out;
  }
}
