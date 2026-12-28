import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { messageText } from "../../shared/message-text.ts";
import type { SessionMeta } from "./store";

export interface ExportableSession {
  meta: SessionMeta;
  messages: readonly AgentMessage[];
}
export interface ExportMarkdownOptions {
  includeTools?: boolean;
}
export interface SessionExportOptions extends ExportMarkdownOptions {
  mode?: "single" | "separate";
}

const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

function imageCount(content: unknown): number {
  return Array.isArray(content) ? content.filter((b) => b?.type === "image").length : 0;
}

function formatJsonFence(value: unknown): string {
  const json = value === undefined ? "{}" : (JSON.stringify(value, null, 2) ?? "{}");
  const maxRun = Math.max(0, ...(json.match(/~+/g) ?? []).map((m) => m.length));
  const fence = "~".repeat(Math.max(3, maxRun + 1));
  return `${fence}json\n${json}\n${fence}`;
}

function render(
  { meta, messages }: ExportableSession,
  opts: ExportMarkdownOptions,
  level: 1 | 2,
): string {
  const heading = "#".repeat(level);
  const body: string[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      const count = imageCount(m.content);
      const text = [messageText(m), count ? `[图片 ×${count}]` : ""].filter(Boolean).join("\n\n");
      if (text.trim()) body.push(`${heading}# 用户\n\n${text}`);
    } else if (m.role === "assistant") {
      const text = m.content
        .map((b) => {
          if (b.type === "text") return b.text;
          if (opts.includeTools === true && b.type === "toolCall")
            return `工具调用 ${b.name}\n\n${formatJsonFence(b.arguments)}`;
          return "";
        })
        .filter(Boolean)
        .join("\n\n");
      if (text.trim()) body.push(`${heading}# 助手\n\n${text}`);
    } else if (m.role === "toolResult" && opts.includeTools === true) {
      const count = imageCount(m.content);
      const text = [messageText(m), count ? `[图片 ×${count}]` : ""].filter(Boolean).join("\n\n");
      if (text.trim()) body.push(`${heading}# 工具结果 ${m.toolName}\n\n${text}`);
    }
  }
  return [
    `${heading} ${meta.title || "新会话"}`,
    [
      `- 所属文献：${meta.paperTitle || meta.itemKey}`,
      `- 文献标识：${meta.libraryID}/${meta.itemKey}`,
      `- 模型：${meta.model || "未指定"}`,
      `- 消息数：${messages.length}`,
      `- 创建时间：${new Date(meta.created).toISOString()}`,
      `- 更新时间：${new Date(meta.updated).toISOString()}`,
    ].join("\n"),
    body.join("\n\n") || "_（暂无对话内容）_",
  ].join("\n\n");
}

export function sessionToMarkdown(
  entry: ExportableSession,
  opts: ExportMarkdownOptions = {},
): string {
  return render(entry, opts, 1);
}

export function sessionsToMarkdown(
  entries: readonly ExportableSession[],
  opts: ExportMarkdownOptions = {},
): string {
  if (entries.length === 1 && entries[0]) return sessionToMarkdown(entries[0], opts);
  if (!entries.length) return "";
  return (
    `# 会话导出（${entries.length} 条）\n\n` +
    entries.map((entry) => render(entry, opts, 2)).join("\n\n---\n\n")
  );
}

export function sessionExportFileName(meta: SessionMeta): string {
  const cleaned = Array.from(meta.title, (c) =>
    c.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(c) ? " " : c,
  )
    .join("")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+/, "");
  const name = Array.from(cleaned)
    .slice(0, 60)
    .join("")
    .replace(/[. ]+$/, "");
  if (!name || WINDOWS_RESERVED_NAME.test(name)) return meta.id;
  return name;
}
