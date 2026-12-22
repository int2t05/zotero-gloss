/**
 * 聊天界面共享的工具元数据、消息内容提取与时间格式化工具。
 */
export const TOOL_LABELS: Record<string, string> = {
  paper_overview: "论文概览",
  paper_search: "论文内搜索",
  paper_read: "阅读论文",
  view_page_image: "查看页面图像",
  get_annotations: "查看批注",
  create_highlight: "创建高亮",
  create_note_annotation: "创建便签",
  update_annotation_comment: "修改批注",
  delete_annotation: "删除批注",
  go_to_page: "跳转页面",
  library_search: "检索文献库",
  list_sessions: "历史会话",
  read_session: "阅读会话",
  search_annotations: "搜索批注",
  save_conclusion: "记录结论",
  create_zotero_note: "创建笔记",
  web_search: "网络搜索",
  web_fetch: "读取网页",
  arxiv_search: "arXiv 检索",
  arxiv_read: "阅读 arXiv",
  scholar_search: "Google Scholar",
};

export const TOOL_ICONS: Record<string, string> = {
  paper_overview: "📄",
  paper_search: "🔎",
  paper_read: "📖",
  view_page_image: "🖼",
  get_annotations: "🖍",
  create_highlight: "🖍",
  create_note_annotation: "🗒",
  update_annotation_comment: "✏️",
  delete_annotation: "🗑",
  go_to_page: "↪",
  library_search: "📚",
  list_sessions: "💬",
  read_session: "💬",
  search_annotations: "🖍",
  save_conclusion: "📌",
  create_zotero_note: "📝",
  web_search: "🌐",
  web_fetch: "🌐",
  arxiv_search: "🧪",
  arxiv_read: "🧪",
  scholar_search: "🎓",
};

export function argSummary(name: string, args: any): string {
  if (!args) return "";
  const v =
    args.query ??
    args.quote ??
    args.section ??
    (args.pages ? `p.${args.pages}` : undefined) ??
    args.url ??
    args.id ??
    args.comment ??
    args.session_id ??
    args.item_key ??
    (args.page ? `p.${args.page}` : "");
  const s = String(v ?? "");
  const extra = args.item_key && name.startsWith("paper_") ? ` [${args.item_key}]` : "";
  return (s.length > 60 ? s.slice(0, 60) + "…" : s) + extra;
}

export function imagesOf(m: any): any[] {
  return Array.isArray(m?.content) ? m.content.filter((c: any) => c.type === "image") : [];
}

export function textOf(m: any): string {
  if (!m) return "";
  if (typeof m.content === "string") return m.content;
  return (m.content || [])
    .filter((c: any) => c.type === "text")
    .map((c: any) => c.text)
    .join("");
}

export function fmtSecs(ms: number): string {
  ms = Math.max(0, ms);
  return ms < 10000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`;
}
