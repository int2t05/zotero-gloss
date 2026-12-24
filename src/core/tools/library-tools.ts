/**
 * Library-wide tools: search papers and annotations across the library.
 */
import { Type } from "@earendil-works/pi-ai";
import { creatorsString, paperTitle, topLevelItem } from "../paper";
import { clip, ok, tool, type Tool, type ToolContext } from "./common";

export function libraryTools(ctx: ToolContext): Tool[] {
  const librarySearch = tool({
    name: "library_search",
    label: "检索文献库",
    description:
      "Search the user's Zotero library for papers. mode 'titleCreatorYear' (default) matches title/author/year; 'fields' also matches abstract, tags etc.; 'everything' also matches indexed full text. Returns item keys usable with paper_* tools.",
    parameters: Type.Object({
      query: Type.String(),
      mode: Type.Optional(
        Type.Union([
          Type.Literal("titleCreatorYear"),
          Type.Literal("fields"),
          Type.Literal("everything"),
        ]),
      ),
      limit: Type.Optional(
        Type.Integer({ minimum: 1, maximum: 50, description: "Default 15, max 50" }),
      ),
    }),
    async execute(_id, p) {
      const limit = Math.min(p.limit || 15, 50);
      const mode = p.mode || "titleCreatorYear";
      const s = new Zotero.Search();
      s.libraryID = ctx.paper.libraryID;
      s.addCondition("quicksearch-" + mode, "contains", p.query);
      s.addCondition("deleted", "false");
      const ids: number[] = await s.search();
      const seen = new Set<number>();
      const items: any[] = [];
      for (const it of Zotero.Items.get(ids)) {
        const top = topLevelItem(it);
        if (!top || top.isNote() || top.isAnnotation?.() || seen.has(top.id)) continue;
        seen.add(top.id);
        items.push(top);
        if (items.length >= limit) break;
      }
      if (!items.length) return ok(`No library items match "${p.query}".`, { count: 0 });
      const lines = items.map((it) => {
        const year = (it.getField?.("date") || "").slice(0, 4);
        const hasPdf = it.isAttachment() ? it.isPDFAttachment() : it.getAttachments().length > 0;
        const venue = it.getField?.("publicationTitle") || it.getField?.("proceedingsTitle") || "";
        return `- item_key=${it.key} | ${paperTitle(it)} | ${creatorsString(it, 3)} | ${year}${venue ? ` | ${clip(venue, 60)}` : ""}${hasPdf ? " | has attachment" : ""}${it.key === ctx.paper.itemKey ? " | (current paper)" : ""}`;
      });
      return ok(lines.join("\n"), { count: items.length });
    },
  });

  const searchAnnotations = tool({
    name: "search_annotations",
    label: "搜索全库批注",
    description: "Search annotation text and comments across ALL papers in the library.",
    parameters: Type.Object({
      query: Type.String(),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: "Default 30" })),
    }),
    async execute(_id, p) {
      const like = `%${p.query.replace(/[%_]/g, "")}%`;
      const ids: number[] = await Zotero.DB.columnQueryAsync(
        `SELECT IA.itemID FROM itemAnnotations IA
         JOIN items I USING (itemID)
         LEFT JOIN itemAttachments ATT ON ATT.itemID = IA.parentItemID
         WHERE I.libraryID = ?
           AND I.itemID NOT IN (SELECT itemID FROM deletedItems)
           AND (IA.parentItemID IS NULL OR IA.parentItemID NOT IN (SELECT itemID FROM deletedItems))
           AND (ATT.parentItemID IS NULL OR ATT.parentItemID NOT IN (SELECT itemID FROM deletedItems))
           AND (IA.text LIKE ? OR IA.comment LIKE ?)
         LIMIT ?`,
        [ctx.paper.libraryID, like, like, Math.min(p.limit || 30, 100)],
      );
      if (!ids?.length) return ok(`No annotations match "${p.query}".`, { count: 0 });
      const anns = await Zotero.Items.getAsync(ids);
      const lines = anns.map((a: any) => {
        const paper = topLevelItem(a);
        return (
          `- [${a.key}] ${clip(paperTitle(paper), 70)} (item_key=${paper?.key}) p.${a.annotationPageLabel || "?"} ${a.annotationType}` +
          (a.annotationText ? `\n  text: ${clip(a.annotationText, 300)}` : "") +
          (a.annotationComment ? `\n  comment: ${clip(a.annotationComment, 300)}` : "")
        );
      });
      return ok(lines.join("\n"), { count: anns.length });
    },
  });

  return [librarySearch, searchAnnotations];
}
