/**
 * Progressive-disclosure access to the current paper (or any library paper via item_key):
 * overview → search → read pages/sections.
 */
import { Type } from "@earendil-works/pi-ai";
import { getSettings } from "../config";
import {
  getAnnotations,
  getItem,
  getMainAttachment,
  getPaperText,
  paperMetadata,
  resolveItemKey,
} from "../paper";
import { findReader, getCurrentPageIndex } from "../reader-utils";
import { listSessionsForPaper } from "../store";
import { loadCachedOutline } from "../outline";
import { outlineToMarkdown } from "../outline-schema";
import { searchPages, sliceWithHint } from "../text";
import { clip, ok, parsePages, tool, type Tool, type ToolContext } from "./common";
import { PAPER_OVERVIEW_DESCRIPTION } from "./tool-descriptions";

const itemKeyParam = Type.Optional(
  Type.String({ description: "Zotero item key of another library paper. Omit for the current paper." }),
);

export function resolvePaperItem(ctx: ToolContext, itemKey?: string): any {
  if (ctx.sharedAttachmentID) {
    if (itemKey && itemKey !== ctx.paper.itemKey) throw new Error("只允许读取当前论文");
    const attachment = Zotero.Items.get(ctx.sharedAttachmentID);
    if (!attachment || attachment.deleted || attachment.libraryID !== ctx.paper.libraryID ||
        (attachment.parentItem || attachment).key !== ctx.paper.itemKey) throw new Error("附件已变化");
    return attachment;
  }
  const item = itemKey ? resolveItemKey(itemKey, ctx.paper.libraryID) : getItem(ctx.paper);
  if (!item) throw new Error(itemKey ? `找不到条目 ${itemKey}，请先用 library_search 获取正确的 item_key` : "当前文献不存在");
  if (!itemKey || itemKey === ctx.paper.itemKey) {
    const attachment = ctx.currentAttachment?.();
    if (attachment && !attachment.deleted && attachment.libraryID === item.libraryID &&
        (attachment.parentItem || attachment).key === item.key) return attachment;
  }
  return item;
}

export function paperTools(ctx: ToolContext): Tool[] {
  const overview = tool({
    name: "paper_overview",
    label: "论文概览",
    description: PAPER_OVERVIEW_DESCRIPTION,
    parameters: Type.Object({
      item_key: itemKeyParam,
      include_outline: Type.Optional(
        Type.Boolean({ description: "Whether to include the cached AI-generated outline summary (default true)." }),
      ),
    }),
    async execute(_id, p) {
      const item = resolvePaperItem(ctx, p.item_key);
      const meta = paperMetadata(item.parentItem || item);
      const text = await getPaperText(item);
      const anns = await getAnnotations(item);
      const parent = item.parentItem || item;
      const sessions = ctx.sharedAttachmentID ? [] : await listSessionsForPaper(parent.libraryID, parent.key);
      const lines = Object.entries(meta).map(([k, v]) => `${k}: ${k === "abstract" ? v : clip(v, 300)}`);
      lines.push(`text source: ${text.source}, pages: ${text.totalPages}, characters: ${text.pages.reduce((n, s) => n + s.length, 0)}`);
      if (!p.item_key || p.item_key === ctx.paper.itemKey) {
        const att = await getMainAttachment(item);
        const reader = att ? findReader(att.id) : null;
        const cur = reader ? getCurrentPageIndex(reader) : null;
        if (cur !== null) lines.push(`user is currently viewing page: ${cur + 1}`);
      }
      if (text.headings.length) {
        lines.push("", "Detected sections (title — page):");
        for (const h of text.headings.slice(0, 80)) lines.push(`- ${h.title} — p.${h.page + 1}`);
      } else if (text.source !== "none") {
        lines.push("", "No section headings detected; use paper_search or read by pages.");
      }
      const includeOutline = p.include_outline !== false;
      // 脉络随附件缓存，传 item 以命中多 PDF 场景下的当前附件。
      const outline =
        includeOutline && !ctx.sharedAttachmentID
          ? await loadCachedOutline({ libraryID: item.libraryID, itemKey: item.key })
          : null;
      if (outline) {
        lines.push(
          "",
          "Paper outline (文章脉络, AI-generated reference summary — not the PDF's original TOC, shown to the user next to the PDF):",
          clip(outlineToMarkdown(outline), 4000),
        );
      }
      if (ctx.sharedAttachmentID) lines.push("", "annotations: " + anns.length);
      else lines.push("", `annotations: ${anns.length}; AI chat sessions about this paper: ${sessions.length}`);
      return ok(lines.join("\n"), { pages: text.totalPages, headings: text.headings.length });
    },
  });

  const read = tool({
    name: "paper_read",
    label: "阅读论文",
    description:
      "Read part of a paper's full text by pages (1-based, e.g. '3' or '3-5') or by section title (from paper_overview). Output is truncated; pass offset (from the previous result) to continue. Prefer paper_search to locate passages before reading.",
    parameters: Type.Object({
      item_key: itemKeyParam,
      pages: Type.Optional(Type.String({ description: "Page(s) to read, 1-based: '4', '4-6', '2,5'" })),
      section: Type.Optional(Type.String({ description: "Section title (or part of it) to read, e.g. 'Method'" })),
      offset: Type.Optional(Type.Number({ description: "Character offset to continue from" })),
    }),
    async execute(_id, p) {
      const item = resolvePaperItem(ctx, p.item_key);
      const text = await getPaperText(item);
      if (!text.pages.length) throw new Error("该文献没有可读取的全文（没有 PDF 附件或尚未索引）");
      const max = getSettings().maxReadChars;
      let body = "";
      let label = "";
      if (p.section) {
        const q = p.section.toLowerCase().trim();
        const hs = text.headings;
        const i = hs.findIndex((h) => h.title.toLowerCase().includes(q));
        if (i === -1) {
          throw new Error(`没有找到标题包含 "${p.section}" 的章节。可用章节：${hs.map((h) => h.title).slice(0, 40).join(" | ") || "（无）"}`);
        }
        const h = hs[i];
        const next = hs[i + 1];
        const chunks: string[] = [];
        for (let pg = h.page; pg < text.pages.length; pg++) {
          const startOff = pg === h.page ? h.offset : 0;
          const endOff = next && next.page === pg ? next.offset : text.pages[pg].length;
          chunks.push(`[Page ${pg + 1}]\n${text.pages[pg].slice(startOff, endOff)}`);
          if (next && next.page <= pg) break;
        }
        body = chunks.join("\n\n");
        label = `section "${h.title}"`;
      } else {
        const idx = p.pages ? parsePages(p.pages, text.pages.length) : [0];
        if (!idx.length) throw new Error(`页码无效，论文共 ${text.pages.length} 页`);
        body = idx.map((i) => `[Page ${i + 1}]\n${text.pages[i]}`).join("\n\n");
        label = `pages ${p.pages || "1"}`;
      }
      const s = sliceWithHint(body, p.offset || 0, max);
      const tail =
        s.nextOffset !== null
          ? `\n\n[Truncated: showing chars ${p.offset || 0}-${s.nextOffset} of ${s.total}. Call paper_read again with the same arguments and offset=${s.nextOffset} to continue.]`
          : "";
      return ok(`(${label} of ${text.totalPages} pages)\n\n${s.text}${tail}`, { chars: s.text.length });
    },
  });

  const search = tool({
    name: "paper_search",
    label: "论文内搜索",
    description:
      "Search inside a paper's full text for a phrase or keywords; returns matching snippets with page numbers. Use English terms for English papers.",
    parameters: Type.Object({
      query: Type.String({ description: "Phrase or keywords" }),
      item_key: itemKeyParam,
      max_results: Type.Optional(Type.Number({ description: "Default 8, max 20" })),
    }),
    async execute(_id, p) {
      const item = resolvePaperItem(ctx, p.item_key);
      const text = await getPaperText(item);
      if (!text.pages.length) throw new Error("该文献没有可搜索的全文");
      const hits = searchPages(text.pages, p.query, Math.min(p.max_results || 8, 20));
      if (!hits.length) return ok(`No matches for "${p.query}". Try different or fewer keywords.`, { count: 0 });
      return ok(hits.map((h, i) => `${i + 1}. [p.${h.page + 1}] ${h.text}`).join("\n\n"), { count: hits.length });
    },
  });

  const annotations = tool({
    name: "get_annotations",
    label: "查看批注",
    description: "List highlights, underlines and notes the user (or AI) made on a paper, with page, color, text, comment and annotation key.",
    parameters: Type.Object({
      item_key: itemKeyParam,
      filter: Type.Optional(Type.String({ description: "Search text, comments, tags or color" })),
      tag: Type.Optional(Type.String({ description: "Exact tag name filter (case-insensitive)" })),
      color: Type.Optional(Type.String({ description: "Exact hex color filter, e.g. #a28ae5" })),
      page: Type.Optional(Type.Integer({ minimum: 1, description: "PDF page (1-based)" })),
      offset: Type.Optional(Type.Integer({ minimum: 0, description: "Skip this many matches" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: "Default 30" })),
    }),
    async execute(_id, p) {
      const item = resolvePaperItem(ctx, p.item_key);
      let anns = await getAnnotations(item);
      const page = p.page;
      if (page) anns = anns.filter(a => a.pageIndex === page - 1);
      if (p.tag) {
        const tag = p.tag.trim().toLowerCase();
        anns = anns.filter((a) => a.tags.some((t) => t.toLowerCase() === tag));
      }
      if (p.color) {
        const color = p.color.trim().toLowerCase();
        anns = anns.filter((a) => a.color.toLowerCase() === color);
      }
      if (p.filter) {
        const f = p.filter.toLowerCase();
        anns = anns.filter((a) => [a.text, a.comment, a.color, ...a.tags].join(" ").toLowerCase().includes(f));
      }
      if (!anns.length) return ok("No annotations.", { count: 0 });
      const start = p.offset || 0;
      const end = Math.min(start + (p.limit || 30), anns.length);
      if (start >= anns.length) return ok("No more annotations.", { count: anns.length });
      const formatField = (label: string, value: string) => {
        if (!value) return "";
        const body = value.length > 500 ? `${clip(value, 500)} (truncated, total ${value.length} chars)` : value;
        return `\n  ${label}: ${body}`;
      };
      const lines = anns.slice(start, end).map(
        (a) =>
          `- [${a.key}] p.${a.pageIndex === null ? a.page : a.pageIndex + 1} ${a.type} ${a.color}${a.tags.length ? ` tags:${a.tags.join(",")}` : ""}` +
          formatField("text", a.text) +
          formatField("comment", a.comment),
      );
      lines.unshift("Matches: " + anns.length + (end < anns.length ? ". Continue with offset=" + end : ""));
      return ok(lines.join("\n"), { count: anns.length });
    },
  });

  return [overview, search, read, annotations];
}
