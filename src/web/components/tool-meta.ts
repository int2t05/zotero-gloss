/**
 * 聊天界面共享的工具元数据、消息内容提取与时间格式化工具。
 */

/** 同时兼容 pi-ai 消息片段与 `turn-groups.ts` 的 `ContentPart` 的结构类型。 */
export interface TranscriptContentPart {
  type?: string;
  id?: string;
  name?: unknown;
  arguments?: unknown;
  text?: string;
  thinking?: string;
  data?: unknown;
  mimeType?: unknown;
  dataUrl?: unknown;
}

export interface ImagePart {
  type: "image";
  data?: string;
  mimeType?: string;
  dataUrl?: string;
}

export interface ActiveToolData {
  id: string;
  name: string;
  args?: unknown;
  startedAt: number;
}

export interface MessageContentLike {
  content?: string | readonly TranscriptContentPart[];
}

export interface TranscriptMessage {
  role?: string;
  content?: string | readonly TranscriptContentPart[];
  toolCallId?: string;
  isError?: boolean;
  durationMs?: number;
  stopReason?: string;
  errorMessage?: string;
  timestamp?: number;
}

export const TOOL_LABELS: Record<string, string> = {
  paper_overview: "论文概览",
  paper_search: "论文内搜索",
  paper_read: "阅读论文",
  view_page_image: "查看页面图像",
  get_annotations: "查看批注",
  create_highlight: "创建高亮",
  update_annotation_comment: "修改批注",
  delete_annotation: "删除批注",
  change_annotations: "安全变更批注",
  go_to_page: "跳转页面",
  library_search: "检索文献库",
  memory_read: "读取论文记忆",
  memory_write: "记下结论",
  search_annotations: "搜索批注",
  web_search: "网络搜索",
  web_fetch: "读取网页",
  arxiv_search: "arXiv 检索",
  arxiv_read: "阅读 arXiv",
  scholar_search: "Google Scholar",
  read: "读取本机文本",
  edit: "写入本机文本",
  bash: "执行本机命令",
};

export const TOOL_ICONS: Record<string, string> = {
  paper_overview: "📄",
  paper_search: "🔎",
  paper_read: "📖",
  view_page_image: "🖼",
  get_annotations: "🖍",
  create_highlight: "🖍",
  update_annotation_comment: "✏️",
  delete_annotation: "🗑",
  change_annotations: "✏️",
  go_to_page: "↪",
  library_search: "📚",
  memory_read: "🧠",
  memory_write: "📝",
  search_annotations: "🖍",
  web_search: "🌐",
  web_fetch: "🌐",
  arxiv_search: "🧪",
  arxiv_read: "🧪",
  scholar_search: "🎓",
  read: "📂",
  edit: "✏️",
  bash: "💻",
};

export function argSummary(name: string, args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const a = args as Record<string, unknown>;
  const v =
    a["query"] ??
    a["quote"] ??
    a["section"] ??
    (a["pages"] ? `p.${String(a["pages"])}` : undefined) ??
    a["url"] ??
    a["id"] ??
    a["comment"] ??
    a["session_id"] ??
    a["item_key"] ??
    (a["page"] ? `p.${String(a["page"])}` : "");
  const s = String(v ?? "");
  const itemKey = a["item_key"];
  const extra = itemKey && name.startsWith("paper_") ? ` [${String(itemKey)}]` : "";
  return (s.length > 60 ? s.slice(0, 60) + "…" : s) + extra;
}

export function imagesOf(m: MessageContentLike | null | undefined): ImagePart[] {
  return Array.isArray(m?.content)
    ? m.content.filter((c): c is ImagePart => c.type === "image")
    : [];
}

export async function copyMessage(
  message: MessageContentLike,
  clipboard: Pick<Clipboard, "writeText"> | null | undefined = typeof navigator !== "undefined"
    ? navigator.clipboard
    : undefined,
): Promise<void> {
  if (typeof clipboard?.writeText !== "function") {
    throw new Error("当前环境不支持剪贴板写入");
  }
  await clipboard.writeText(textOf(message));
}

export function textOf(m: MessageContentLike | null | undefined): string {
  if (!m) return "";
  if (typeof m.content === "string") return m.content;
  return (m.content || [])
    .filter(
      (c): c is TranscriptContentPart & { type: "text"; text: string } =>
        c.type === "text" && typeof c.text === "string",
    )
    .map((c) => c.text)
    .join("");
}

export function fmtSecs(ms: number): string {
  const clamped = Math.max(0, ms);
  return clamped < 10000 ? `${(clamped / 1000).toFixed(1)}s` : `${Math.round(clamped / 1000)}s`;
}
