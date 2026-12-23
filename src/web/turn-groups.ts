/**
 * 聊天消息轮次与思考/工具调用过程归组的纯函数模块（无 Preact / DOM 依赖，便于单测）。
 */

export interface ProcItem {
  kind: "thinking" | "text" | "tool";
  part: any;
  key: string;
  /** 是否属于当前正在流式输出的消息 */
  live: boolean;
  /** 是否为所属消息的最后一个片段 */
  lastPart: boolean;
}

export interface TurnGroup {
  user: any | null;
  assistants: any[];
}

export function hasNonEmptyText(m: any): boolean {
  return (m?.content || []).some((c: any) => c.type === "text" && c.text?.trim());
}

export function hasToolCall(m: any): boolean {
  return (m?.content || []).some((c: any) => c.type === "toolCall");
}

/** 将已提交消息与流式消息按 user/assistant 轮次分组。 */
export function groupTurns(messages: any[], streaming: any | null): TurnGroup[] {
  const visible = messages.filter((m) => m.role === "user" || m.role === "assistant");
  const all = streaming ? [...visible, streaming] : visible;
  const turns: TurnGroup[] = [];
  for (const m of all) {
    if (m.role === "user") {
      turns.push({ user: m, assistants: [] });
    } else {
      if (!turns.length) turns.push({ user: null, assistants: [] });
      turns[turns.length - 1].assistants.push(m);
    }
  }
  return turns;
}

/** 将单轮助手消息拆分为折叠过程区（process）与最终回复区（rest）。 */
export function splitAssistantTurn(
  msgs: any[],
  liveMsg: any | null,
): { process: any[]; rest: any[]; finalMsg: any | undefined } {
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
export function buildProcessItems(msgs: any[], liveMsg: any | null): ProcItem[] {
  const items: ProcItem[] = [];
  msgs.forEach((m, mi) => {
    const isLive = m === liveMsg;
    const parts: any[] = m.content || [];
    parts.forEach((c, i) => {
      const lastPart = i === parts.length - 1;
      const base = { part: c, key: `${mi}-${c.id || i}`, live: isLive, lastPart };
      if (c.type === "toolCall") {
        items.push({ kind: "tool", ...base });
      } else if (c.type === "text" && c.text?.trim()) {
        items.push({ kind: "text", ...base });
      } else if (c.type === "thinking" && ((c.thinking || "").trim() || (isLive && lastPart))) {
        items.push({ kind: "thinking", ...base });
      }
    });
  });
  return items;
}

/** 判断在当前流式状态下是否需要展示兜底的“正在思考…”占位。 */
export function shouldShowWaiting(
  isStreaming: boolean,
  streaming: any | null,
  messages: any[],
  pending: Set<string>,
): boolean {
  if (!isStreaming || streaming) return false;
  const visible = messages.filter((m) => m.role === "user" || m.role === "assistant");
  const lastMsg = visible[visible.length - 1];
  return !lastMsg || lastMsg.role !== "assistant" || (!hasToolCall(lastMsg) && pending.size === 0);
}
