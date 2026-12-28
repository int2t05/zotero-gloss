import { likeContainsPattern } from "../platform/db";
import { Type } from "@earendil-works/pi-ai";
import {
  changeAnnotation,
  createHighlight,
  deleteAnnotation,
  getAnnotations,
  updateAnnotationComment,
} from "./annotate";
import {
  checkAnnotationSemantics,
  formatAnnotationSummaryHeader,
  formatOverlapWarning,
  formatSemanticWarning,
  summarizeAnnotations,
} from "./annotation-guard";
import { paperTitle, topLevelItem } from "../pdf/paper";
import {
  COMMENT_FORMAT_TEMPLATE,
  COMMENT_LIMIT,
  COMMENT_MATH_ALLOWANCE,
  COMMENT_PROCESS_LOG_WORDS,
  COMMENT_TARGET_LENGTH,
  commentProblems,
} from "../../shared/note-format";
import { formatColorRoleGuide } from "../../shared/reading-colors";
import {
  clip,
  itemKeyParam,
  ok,
  resolvePaperItem,
  tool,
  type Tool,
  type ToolContext,
} from "../integrations/common";

const WRITE_SCOPE =
  "Only act on the exact objects explicitly authorized in the current turn. Analysis questions are read-only. ‘可以’ covers only the immediately preceding pending list. Never reuse completed approvals. ";

const COMMENT_STYLE = `Format: "${COMMENT_FORMAT_TEMPLATE}" (target ≤ ${COMMENT_TARGET_LENGTH} chars, hard limit ≤ ${COMMENT_LIMIT} characters). Avoid process-log wording (${COMMENT_PROCESS_LOG_WORDS.map((w) => `"${w}"`).join("/")}). **bold**, *italic* and ${COMMENT_MATH_ALLOWANCE} math are allowed (shown as Unicode); no headings, tables, code blocks, display math or nested lists. Put longer explanations in the chat reply instead.`;

/** Reject comments that are too long / structured, with a message telling the agent how to fix it. */
function checkComment(comment: string | undefined): void {
  if (!comment) return;
  const problems = commentProblems(comment);
  if (problems.length) {
    throw new Error(
      `Annotation comment rejected: ${problems.join("; ")}. Rewrite it more briefly and call the tool again. ${COMMENT_STYLE}`,
    );
  }
}
const colorParam = Type.Optional(
  Type.String({
    description: `${formatColorRoleGuide(" | ", (c, r) => `${c} (${r})`)}, or #rrggbb. Default: AI color.`,
  }),
);
const tagsParam = Type.Optional(
  Type.Array(Type.String(), {
    description:
      "Optional orthogonal tags (section / evidence provenance / action, no leading #; merged and deduplicated with configured AI tag). Do not pass color-synonym tags or 脉络.",
  }),
);

export function annotationTools(ctx: ToolContext): Tool[] {
  const getAnns = tool({
    name: "get_annotations",
    label: "查看批注",
    description:
      "List highlights, underlines and notes the user (or AI) made on a paper, with page, color, text, comment and annotation key.",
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
      const allAnns = await getAnnotations(item);
      if (!allAnns.length) return ok("No annotations.", { count: 0 });
      const summary = summarizeAnnotations(allAnns);
      const header = formatAnnotationSummaryHeader(summary);
      let anns = allAnns;
      const page = p.page;
      if (page) anns = anns.filter((a) => a.pageIndex === page - 1);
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
        anns = anns.filter((a) =>
          [a.text, a.comment, a.color, ...a.tags].join(" ").toLowerCase().includes(f),
        );
      }
      if (!anns.length) return ok(`${header}\nMatches: 0`, { count: 0, summary });
      const start = p.offset || 0;
      const end = Math.min(start + (p.limit || 30), anns.length);
      if (start >= anns.length)
        return ok(`${header}\nNo more annotations. (Matches: ${anns.length})`, {
          count: anns.length,
          summary,
        });
      const formatField = (label: string, value: string) => {
        if (!value) return "";
        const body =
          value.length > 500
            ? `${clip(value, 500)} (truncated, total ${value.length} chars)`
            : value;
        return `\n  ${label}: ${body}`;
      };
      const lines = anns
        .slice(start, end)
        .map(
          (a) =>
            `- [${a.key}] p.${a.pageIndex === null ? a.page : a.pageIndex + 1} ${a.type} ${a.color}${a.tags.length ? ` tags:${a.tags.join(",")}` : ""}` +
            formatField("text", a.text) +
            formatField("comment", a.comment),
        );
      lines.unshift(
        "Matches: " + anns.length + (end < anns.length ? ". Continue with offset=" + end : ""),
      );
      lines.unshift(header);
      return ok(lines.join("\n"), { count: anns.length, summary });
    },
  });

  if (ctx.sharedAttachmentID !== undefined) return [getAnns];
  const searchAnnotations = tool({
    name: "search_annotations",
    label: "搜索当前文库批注",
    description: "Search annotation text and comments across ALL papers in the current library.",
    parameters: Type.Object({
      query: Type.String(),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: "Default 30" })),
    }),
    async execute(_id, p) {
      const like = likeContainsPattern(p.query);
      const ids: number[] = await Zotero.DB.columnQueryAsync(
        `SELECT IA.itemID FROM itemAnnotations IA
         JOIN items I USING (itemID)
         LEFT JOIN itemAttachments ATT ON ATT.itemID = IA.parentItemID
         WHERE I.libraryID = ?
           AND I.itemID NOT IN (SELECT itemID FROM deletedItems)
           AND (IA.parentItemID IS NULL OR IA.parentItemID NOT IN (SELECT itemID FROM deletedItems))
           AND (ATT.parentItemID IS NULL OR ATT.parentItemID NOT IN (SELECT itemID FROM deletedItems))
           AND (IA.text LIKE ? ESCAPE '\\' OR IA.comment LIKE ? ESCAPE '\\')
         LIMIT ?`,
        [ctx.paper.libraryID, like, like, Math.min(p.limit || 30, 100)],
      );
      if (!ids?.length) return ok(`No annotations match "${p.query}".`, { count: 0 });
      const anns = await Zotero.Items.getAsync(ids);
      const lines = anns.map((a) => {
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

  const highlight = tool({
    name: "create_highlight",
    label: "创建高亮",
    description:
      WRITE_SCOPE +
      "Highlight (or underline) a passage only in the current paper's PDF and optionally attach a comment. `quote` must be copied VERBATIM from paper_read/paper_search output and lie within one page (one to a few sentences). Give the 1-based page if known.",
    parameters: Type.Object({
      quote: Type.String({ description: "Exact text from the paper" }),
      page: Type.Optional(
        Type.Integer({ minimum: 1, description: "1-based page number where the quote is" }),
      ),
      comment: Type.Optional(
        Type.String({ description: `Comment attached to the highlight. ${COMMENT_STYLE}` }),
      ),
      color: colorParam,
      tags: tagsParam,
      style: Type.Optional(
        Type.Union([Type.Literal("highlight"), Type.Literal("underline")], {
          description:
            "highlight: key conclusions, mechanisms, evidence, and gaps; underline: terms, definitions, citations, and secondary pointers.",
        }),
      ),
      item_key: Type.Optional(
        Type.String({ description: "Current paper key only. Prefer omitting it." }),
      ),
    }),
    executionMode: "sequential",
    async execute(_id, p) {
      checkComment(p.comment);
      if (p.item_key !== undefined && p.item_key !== ctx.paper.itemKey)
        throw Error("仅可在当前论文创建批注");
      const item = resolvePaperItem(ctx);
      if (
        item.deleted ||
        item.parentItem?.deleted ||
        item.libraryID !== ctx.paper.libraryID ||
        (item.parentItem || item).key !== ctx.paper.itemKey
      )
        throw Error("仅可在当前论文创建批注");
      const r = await createHighlight(item, {
        quote: p.quote,
        ...(p.page !== undefined ? { page: p.page } : {}),
        ...(p.comment !== undefined ? { comment: p.comment } : {}),
        ...(p.color !== undefined ? { color: p.color } : {}),
        ...(p.style !== undefined ? { type: p.style } : {}),
        ...(p.tags !== undefined ? { tags: p.tags } : {}),
      });
      ctx.notify({
        type: "annotation-created",
        key: r.key,
        attachmentID: r.attachmentID,
        page: r.pageLabel,
        libraryID: item.libraryID,
        itemKey: (item.parentItem || item).key,
      });
      const pageNum = r.pageIndex + 1;
      const labelPart = r.pageLabel && r.pageLabel !== String(pageNum) ? ` (${r.pageLabel})` : "";
      const overlapWarning = formatOverlapWarning(r.overlaps ?? [], "create");
      const semanticWarnings = checkAnnotationSemantics({
        ...(p.color !== undefined ? { color: p.color } : {}),
        ...(p.style !== undefined ? { style: p.style } : {}),
        ...(p.tags !== undefined ? { tags: p.tags } : {}),
        ...(p.comment !== undefined ? { comment: p.comment } : {}),
      });
      const semanticWarning = formatSemanticWarning(semanticWarnings);
      const msg = `Created ${p.style || "highlight"} [${r.key}] on page ${pageNum}${labelPart} (pageCount=${r.pageCount}, totalCount=${r.totalCount}): "${r.text.slice(0, 120)}"`;
      const parts = [msg, overlapWarning, semanticWarning].filter(Boolean);
      return ok(parts.join("\n"), {
        key: r.key,
        page: pageNum,
        pageLabel: r.pageLabel,
        pageCount: r.pageCount,
        totalCount: r.totalCount,
        overlaps: r.overlaps ?? [],
        semanticWarnings,
      });
    },
  });

  const updateComment = tool({
    name: "update_annotation_comment",
    label: "修改批注评论",
    description:
      WRITE_SCOPE +
      "Replace or append to the comment of an existing annotation (key from get_annotations).",
    parameters: Type.Object({
      annotation_key: Type.String(),
      comment: Type.String({ description: COMMENT_STYLE }),
      mode: Type.Optional(Type.Union([Type.Literal("replace"), Type.Literal("append")])),
    }),
    async execute(_id, p) {
      checkComment(p.comment);
      const target = resolvePaperItem(ctx);
      await updateAnnotationComment(target, p.annotation_key, p.comment, p.mode || "append");
      ctx.notify({
        type: "annotation-updated",
        key: p.annotation_key,
        libraryID: ctx.paper.libraryID,
        itemKey: (target.parentItem || target).key,
      });
      return ok(`Updated comment of annotation ${p.annotation_key}.`);
    },
  });

  const removeAnnotation = tool({
    name: "delete_annotation",
    label: "删除批注",
    description:
      WRITE_SCOPE +
      "Soft-delete an existing annotation in the current paper (moves it to Zotero Trash, recoverable). Confirm the key with get_annotations first; only use when the user explicitly asks to remove it in this turn. Questions about duplicates or deletability are read-only. Never delete first to change style, merge or recolor.",
    parameters: Type.Object({
      annotation_key: Type.String({ description: "Annotation key from get_annotations" }),
    }),
    executionMode: "sequential",
    async execute(_id, p) {
      const target = resolvePaperItem(ctx);
      const r = await deleteAnnotation(target, p.annotation_key);
      ctx.notify({
        type: "annotation-deleted",
        key: p.annotation_key,
        page: r.pageLabel,
        libraryID: ctx.paper.libraryID,
        itemKey: (target.parentItem || target).key,
      });
      const warning = formatOverlapWarning(r.overlaps, "delete");
      const pagePart = r.pageLabel ? ` (page ${r.pageLabel})` : "";
      const textPart = r.text ? `: "${r.text}"` : "";
      const msg = `Soft-deleted annotation ${r.key}${pagePart}${textPart} (moved to Trash).`;
      return ok(warning ? `${msg}\n${warning}` : msg, {
        key: r.key,
        pageLabel: r.pageLabel,
        text: r.text,
        overlaps: r.overlaps,
      });
    },
  });

  const change = tool({
    name: "change_annotations",
    label: "安全变更批注",
    executionMode: "sequential",
    description:
      WRITE_SCOPE +
      "After get_annotations, update color or replace the complete tag list in place, merge source key into target into, or rebuild text markup for a style change. Merge and rebuild move the source to Trash only after saving the destination. Stop on first failure.",
    parameters: Type.Object({
      changes: Type.Array(
        Type.Union([
          Type.Object({
            action: Type.Literal("update"),
            key: Type.String(),
            color: colorParam,
            tags: Type.Optional(Type.Array(Type.String())),
          }),
          Type.Object({ action: Type.Literal("merge"), key: Type.String(), into: Type.String() }),
          Type.Object({
            action: Type.Literal("rebuild"),
            key: Type.String(),
            style: Type.Union([Type.Literal("highlight"), Type.Literal("underline")]),
          }),
        ]),
        { minItems: 1 },
      ),
    }),
    async execute(_id, p) {
      const target = resolvePaperItem(ctx);
      const results: {
        key: string;
        action: string;
        status: "success" | "failed" | "skipped";
        destination?: string;
        error?: string;
      }[] = [];
      let stopped = false;
      for (const entry of p.changes) {
        const { key, action } = entry;
        if (stopped) {
          results.push({ key, action, status: "skipped" });
          continue;
        }
        try {
          const destination = await changeAnnotation(target, entry);
          results.push({ key, action, status: "success", destination });
        } catch (error) {
          stopped = true;
          results.push({ key, action, status: "failed", error: String(error) });
        }
      }
      const changed = results.findLast((r) => r.status === "success");
      if (changed || stopped)
        ctx.notify({
          type: "annotation-updated",
          key: changed?.destination,
          libraryID: ctx.paper.libraryID,
          itemKey: ctx.paper.itemKey,
          batch: true,
        });
      return ok(JSON.stringify(results), results);
    },
  });
  return [getAnns, searchAnnotations, highlight, updateComment, removeAnnotation, change];
}
