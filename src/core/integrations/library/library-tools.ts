/**
 * Library-wide tools: search papers across the library.
 */
import { Type } from "@earendil-works/pi-ai";
import { creatorsString, paperTitle, topLevelItem } from "../../pdf/paper";
import { clip, ok, tool, type Tool, type ToolContext } from "../common";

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
      const items: ZoteroItem[] = [];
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

  return [librarySearch];
}
