/**
 * 聊天消息轮次与思考/工具调用过程归组的纯函数模块（无 Preact / DOM 依赖，便于单测）。
 */

export interface ContentPart {
  type?: string;
  id?: string;
  text?: string;
  thinking?: string;
  name?: unknown;
  arguments?: unknown;
}

export interface ToolCallPart extends ContentPart {
  type: "toolCall";
  id: string;
}

export interface TextPart extends ContentPart {
  type: "text";
  text: string;
}

export interface ThinkingPart extends ContentPart {
  type: "thinking";
  thinking?: string;
}

export interface MessageLike {
  role?: string;
  content?: string | readonly ContentPart[];
  timestamp?: number;
}

interface ProcItemBase {
  key: string;
  /** 是否属于当前正在流式输出的消息 */
  live: boolean;
  /** 是否为所属消息的最后一个片段 */
  lastPart: boolean;
}

export type ProcItem =
  | (ProcItemBase & { kind: "tool"; part: ToolCallPart })
  | (ProcItemBase & { kind: "text"; part: TextPart; messageIndex: number })
  | (ProcItemBase & { kind: "thinking"; part: ThinkingPart });

export interface TurnGroup<M extends MessageLike = MessageLike> {
  user: M | null;
  assistants: M[];
}

function contentPartsOf(m: MessageLike | null | undefined): readonly ContentPart[] {
  return Array.isArray(m?.content) ? m.content : [];
}

export function hasNonEmptyText(m: MessageLike | null | undefined): boolean {
  return contentPartsOf(m).some((c) => c.type === "text" && !!c.text?.trim());
}

export function hasToolCall(m: MessageLike | null | undefined): boolean {
  return contentPartsOf(m).some((c) => c.type === "toolCall");
}

/** 将已提交消息与流式消息按 user/assistant 轮次分组。 */
export function groupTurns<M extends MessageLike>(
  messages: M[],
  streaming: M | null,
): TurnGroup<M>[] {
  const visible = messages.filter((m) => m.role === "user" || m.role === "assistant");
  const all = streaming ? [...visible, streaming] : visible;
  const turns: TurnGroup<M>[] = [];
  for (const m of all) {
    if (m.role === "user") {
      turns.push({ user: m, assistants: [] });
    } else {
      let lastTurn = turns[turns.length - 1];
      if (!lastTurn) {
        lastTurn = { user: null, assistants: [] };
        turns.push(lastTurn);
      }
      lastTurn.assistants.push(m);
    }
  }
  return turns;
}

/** 将单轮助手消息拆分为折叠过程区（process）与最终回复区（rest）。 */
export function splitAssistantTurn<M extends MessageLike>(
  msgs: M[],
  liveMsg: M | null,
): { process: M[]; rest: M[]; finalMsg: M | undefined } {
  let split = -1;
  msgs.forEach((m, i) => {
    if (hasToolCall(m)) split = i;
  });
  // 流式尾消息尚无正文时继续留在过程折叠区，避免出现空白回答块
  const last = msgs[msgs.length - 1];
  if (split >= 0 && last === liveMsg && !hasNonEmptyText(last)) {
    split = msgs.length - 1;
  }
  return {
    process: msgs.slice(0, split + 1),
    rest: msgs.slice(split + 1),
    finalMsg: last,
  };
}

/** 从过程区消息列表中扁平化出需要展示的思考/文本/工具调用条目。 */
export function buildProcessItems<M extends MessageLike>(msgs: M[], liveMsg: M | null): ProcItem[] {
  const items: ProcItem[] = [];
  msgs.forEach((m, mi) => {
    const isLive = m === liveMsg;
    const parts = contentPartsOf(m);
    parts.forEach((c, i) => {
      const lastPart = i === parts.length - 1;
      const base = { key: `${mi}-${c.id || i}`, live: isLive, lastPart };
      if (c.type === "toolCall") {
        items.push({ kind: "tool", part: c as ToolCallPart, ...base });
      } else if (c.type === "text" && c.text?.trim()) {
        items.push({ kind: "text", messageIndex: mi, part: c as TextPart, ...base });
      } else if (c.type === "thinking" && ((c.thinking || "").trim() || (isLive && lastPart))) {
        items.push({ kind: "thinking", part: c as ThinkingPart, ...base });
      }
    });
  });
  return items;
}

/** 判断在当前流式状态下是否需要展示兜底的“正在思考…”占位。 */
export function shouldShowWaiting<M extends MessageLike>(
  isStreaming: boolean,
  streaming: M | null,
  messages: M[],
  pending: Set<string>,
): boolean {
  if (!isStreaming || streaming) return false;
  const visible = messages.filter((m) => m.role === "user" || m.role === "assistant");
  const lastMsg = visible[visible.length - 1];
  return lastMsg?.role !== "assistant" || (!hasToolCall(lastMsg) && pending.size === 0);
}
