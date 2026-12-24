/**
 * 纯事件翻译状态机：将 CLI JSONL 事件（`CliEvent`）与 MCP bridge 工具回调
 * 翻译为 pi `AgentEvent` 序列，并维护交错文本/思考/工具调用的消息切分与配对。
 * 不依赖 Zotero 全局或任何 I/O，便于直接进行单元测试。
 */
import type { AgentEvent } from "@earendil-works/pi-agent-core";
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
  private readonly results = new Map<string, any>();
  private cur: any = null;

  constructor(opts: CliEventTranslatorOptions) {
    this.provider = opts.provider;
    this.modelId = opts.modelId;
    this.pending = opts.pendingToolCalls ?? new Set<string>();
    this.now = opts.now ?? Date.now;
  }

  private newAssistant(): any {
    return {
      role: "assistant",
      content: [],
      api: "cli",
      provider: this.provider,
      model: this.modelId,
      usage: { ...ZERO_USAGE },
      stopReason: "stop",
      timestamp: this.now(),
    };
  }

  /** 开启一轮对话；传入 `userMsg` 时同步产生用户消息的 start/end 事件。 */
  start(userMsg?: any): AgentEvent[] {
    const out: AgentEvent[] = [{ type: "agent_start" } as AgentEvent];
    if (userMsg) {
      out.push({ type: "message_start", message: userMsg } as AgentEvent);
      out.push({ type: "message_end", message: userMsg } as AgentEvent);
    }
    this.cur = this.newAssistant();
    out.push({ type: "message_start", message: this.cur } as AgentEvent);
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
      arguments: call.args || {},
    });
    this.pending.add(call.id);
    return [
      {
        type: "tool_execution_start",
        toolCallId: call.id,
        toolName: call.name,
        args: call.args,
      } as AgentEvent,
      { type: "message_update", message: cur } as AgentEvent,
    ];
  }

  /** 记录一次工具调用结束；若当前消息内全部工具均已返回则立即切分提交。 */
  toolEnd(call: ToolCallInfo, content: any[], details: any, isError: boolean): AgentEvent[] {
    const cur = this.ensureCur();
    this.pending.delete(call.id);
    this.results.set(call.id, {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content,
      details,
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
      } as AgentEvent,
    ];
    const calls = cur.content.filter((c: any) => c.type === "toolCall");
    if (calls.length && calls.every((c: any) => this.results.has(c.id))) {
      out.push(...this.flush(false));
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
      const call = cur.content.find((c: any) => c.type === "toolCall" && c.id === id);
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
      if (cur.content.some((c: any) => c.type === "toolCall")) {
        out.push(...this.flush(false));
      }
      this.cur.stopReason = aborted ? "aborted" : "error";
      if (error) this.cur.errorMessage = error;
    }

    if (this.cur.content.length || this.cur.stopReason !== "stop") {
      const final = this.cur;
      out.push({ type: "message_end", message: final } as AgentEvent);
      for (const c of final.content.filter((x: any) => x.type === "toolCall")) {
        const r = this.results.get(c.id);
        if (r) {
          out.push({ type: "message_end", message: r } as AgentEvent);
          this.results.delete(c.id);
        }
      }
      out.push({ type: "turn_end", message: final, toolResults: [] } as AgentEvent);
    }

    this.cur = null;
    out.push({ type: "agent_end", messages: [] } as AgentEvent);
    return out;
  }

  private ensureCur(): any {
    if (!this.cur) this.cur = this.newAssistant();
    return this.cur;
  }

  private appendBlock(type: "text" | "thinking", delta: string): AgentEvent[] {
    if (!delta) return [];
    const out: AgentEvent[] = [];
    if (this.ensureCur().content.some((c: any) => c.type === "toolCall")) {
      out.push(...this.flush(false));
    }
    const cur = this.ensureCur();
    // 新消息不保留解析器插在两段消息之间的前导空白。
    if (!cur.content.length) delta = delta.replace(/^\s+/, "");
    if (!delta) return out;
    const last = cur.content[cur.content.length - 1];
    if (last && last.type === type) {
      if (type === "text") last.text += delta;
      else last.thinking += delta;
    } else {
      cur.content.push(
        type === "text" ? { type: "text", text: delta } : { type: "thinking", thinking: delta },
      );
    }
    out.push({ type: "message_update", message: cur } as AgentEvent);
    return out;
  }

  /** 提交当前 assistant 消息及已完成的工具结果，并开启下一条消息。 */
  private flush(final: boolean): AgentEvent[] {
    const out: AgentEvent[] = [];
    const cur = this.ensureCur();
    const calls = cur.content.filter((c: any) => c.type === "toolCall");
    if (cur.content.length) {
      if (calls.length) cur.stopReason = "toolUse";
      out.push({ type: "message_end", message: cur } as AgentEvent);
      for (const c of calls) {
        const r = this.results.get(c.id);
        if (r) {
          out.push({ type: "message_end", message: r } as AgentEvent);
          this.results.delete(c.id);
        }
      }
      out.push({ type: "turn_end", message: cur, toolResults: [] } as AgentEvent);
    }
    this.cur = final ? null : this.newAssistant();
    if (!final) out.push({ type: "message_start", message: this.cur } as AgentEvent);
    return out;
  }
}
