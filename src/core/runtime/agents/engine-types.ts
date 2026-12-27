/**
 * 统一的 AgentEngine 最小契约与纯快照辅助函数。
 * 供 `SessionRuntime`、`CliAgentEngine` 与 pi `Agent` 适配器共享，解耦具体后端实现。
 */
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, ImageContent, Model } from "@earendil-works/pi-ai";
import type { Tool } from "../../integrations/common";

export interface AgentEngineState {
  systemPrompt: string;
  model: Model<Api>;
  thinkingLevel: string;
  tools: Tool[];
  messages: AgentMessage[];
  isStreaming: boolean;
  streamingMessage?: AgentMessage | null;
  pendingToolCalls: ReadonlySet<string>;
}

/** 聊天会话依赖的最小引擎接口。 */
export interface AgentEngine {
  readonly state: AgentEngineState;
  subscribe(fn: (e: AgentEvent) => void): () => void;
  prompt(text: string, images?: ImageContent[]): Promise<void>;
  followUp(msg: AgentMessage): void;
  continue(): Promise<void>;
  abort(): void;
  waitForIdle(): Promise<void>;
  clearAllQueues?(): void;
}

/** 从引擎实时状态提取可序列化的运行时字段（纯函数，便于单测）。 */
export function extractEngineSnapshot(
  state: Omit<AgentEngineState, "model" | "streamingMessage"> & {
    model: { id: string } | undefined;
    streamingMessage?: unknown;
  },
): {
  isStreaming: boolean;
  hasStreamingMessage: boolean;
  pendingTools: string[];
  modelId: string;
  thinkingLevel: string;
} {
  return {
    isStreaming: Boolean(state.isStreaming),
    hasStreamingMessage: Boolean(state.isStreaming && state.streamingMessage),
    pendingTools: [...state.pendingToolCalls],
    modelId: String(state.model?.id ?? ""),
    thinkingLevel: String(state.thinkingLevel ?? ""),
  };
}

/** 过滤系统提示消息（加载时会按当前设置重建）。 */
export function filterVisibleMessages<T extends { role?: string }>(messages: readonly T[]): T[] {
  return (messages || []).filter((m) => m?.role !== "system");
}
