import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import { clampThinking, isCliModel, streamFn } from "../llm";
import { readPromptMemory } from "../../memory/memory";
import type { PaperRef } from "../../pdf/paper";
import type { Tool } from "../../integrations/common";
import { modelSupportsImages } from "../../pdf/vision";
import { CliAgentEngine } from "./engine";
import { filterVisibleMessages, type AgentEngine } from "./engine-types";

interface EngineContext {
  sessionId: string;
  paper: PaperRef;
  systemPrompt: string | ((cli: boolean) => string);
  tools: Record<"pi" | "cli", () => Tool[]>;
  onEvent: (event: AgentEvent) => void;
}

interface EngineOptions extends EngineContext {
  model: Model<Api>;
  thinkingLevel: string;
  messages: AgentMessage[];
}

export class EngineSession {
  private readonly context: EngineContext;
  private engine: AgentEngine;
  private unsubscribe: () => void;

  constructor({ model, thinkingLevel, messages, ...context }: EngineOptions) {
    this.context = context;
    this.engine = this.create(model, clampThinking(model, thinkingLevel), messages);
    this.unsubscribe = this.engine.subscribe(context.onEvent);
  }

  get current(): AgentEngine {
    return this.engine;
  }

  get supportsImages(): boolean {
    const { model } = this.engine.state;
    // CLI 可通过工作区文件接收图片。
    return isCliModel(model.id) || modelSupportsImages(model);
  }

  setModel(model: Model<Api>, thinkingLevel?: string): void {
    const state = this.engine.state;
    const level = clampThinking(model, thinkingLevel || state.thinkingLevel);
    if (isCliModel(model.id) !== isCliModel(state.model.id)) {
      this.replace(model, level);
      return;
    }
    state.model = model;
    state.thinkingLevel = level;
    this.refreshTools();
  }

  refreshTools(): void {
    const state = this.engine.state;
    if (isCliModel(state.model.id)) return;
    const next = this.context.tools.pi();
    const retained = (tool: { name: string; description: string }) =>
      next.some((t) => t.name === tool.name && t.description === tool.description);
    const revoked = state.tools.some((t) => !retained(t));
    state.tools = next;
    if (!revoked) return;
    // pi 会复制每次执行的工具快照，并把声明（含路径）写入系统消息。
    if (state.isStreaming) this.engine.abort();
    state.messages = state.messages.map((m) =>
      m.role === "system" && m.toolsAdded ? { ...m, toolsAdded: m.toolsAdded.filter(retained) } : m,
    );
  }

  refreshPrompt(): void {
    const { model, thinkingLevel } = this.engine.state;
    this.replace(model, thinkingLevel);
  }

  private replace(model: Model<Api>, level: string): void {
    const { isStreaming, messages } = this.engine.state;
    if (isStreaming) throw new Error("请等当前回答结束后再切换模型来源");
    const next = this.create(model, level, filterVisibleMessages(messages));
    this.dispose();
    this.engine = next;
    this.unsubscribe = next.subscribe(this.context.onEvent);
  }

  private create(model: Model<Api>, level: string, messages: AgentMessage[]): AgentEngine {
    const { sessionId, paper, systemPrompt, tools } = this.context;
    const cli = isCliModel(model.id);
    const initialState = {
      systemPrompt: typeof systemPrompt === "function" ? systemPrompt(cli) : systemPrompt,
      model,
      thinkingLevel: level as ThinkingLevel,
      tools: cli ? tools.cli() : tools.pi(),
      messages,
    };
    if (cli) return new CliAgentEngine(sessionId, paper, initialState);
    return new Agent({
      initialState,
      sessionId,
      toolExecution: "parallel",
      // 只修改本次请求的副本，避免追问、重试和切换引擎时重复注入。
      streamFn: async (target, context, options) => {
        if (options?.signal?.aborted) throw new Error("请求已取消");
        const memory = await readPromptMemory(paper);
        if (options?.signal?.aborted) throw new Error("请求已取消");
        const [base, ...rest] = context.messages;
        if (!memory || base?.role !== "system") return streamFn(target, context, options);
        const system = { ...base, sections: { ...base.sections, glossMemory: memory } };
        return streamFn(target, { ...context, messages: [system, ...rest] }, options);
      },
    });
  }

  dispose(): void {
    this.unsubscribe();
    this.engine.abort();
  }
}
