export interface TextBlock {
  readonly type: string;
  readonly text?: string | undefined;
}

export interface MessageWithContent {
  readonly content?: string | readonly TextBlock[] | undefined;
}

/** 提取消息中的纯文本内容，非字符串时按换行拼接全部 `type === "text"` 片段。 */
export function messageText(m: MessageWithContent | undefined): string {
  if (typeof m?.content === "string") return m.content;
  const parts: string[] = [];
  for (const block of m?.content ?? []) {
    if (block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("\n");
}
