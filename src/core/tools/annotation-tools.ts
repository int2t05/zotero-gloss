import { Type } from "@earendil-works/pi-ai";
import { createHighlight, deleteAnnotation, updateAnnotationComment } from "../annotate";
import {
  assertEditablePaperAnnotation,
  checkAnnotationSemantics,
  formatOverlapWarning,
  formatSemanticWarning,
} from "./annotation-guard";
import { getMainAttachment } from "../paper";
import { ensureReader, navigateToPage, selectReaderTab } from "../reader-utils";
import {
  COMMENT_FORMAT_TEMPLATE,
  COMMENT_LIMIT,
  COMMENT_MATH_ALLOWANCE,
  COMMENT_PROCESS_LOG_WORDS,
  COMMENT_TARGET_LENGTH,
  commentProblems,
} from "../../shared/note-format";
import { formatColorRoleGuide } from "../../shared/reading-colors";
import { itemKeyParam, ok, resolvePaperItem, tool, type Tool, type ToolContext } from "./common";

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
  const highlight = tool({
    name: "create_highlight",
    label: "创建高亮",
    description:
      "Highlight (or underline) a passage in the paper's PDF and optionally attach a comment. `quote` must be copied VERBATIM from paper_read/paper_search output and lie within one page (one to a few sentences). Give the 1-based page if known.",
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
      item_key: itemKeyParam,
    }),
    executionMode: "sequential",
    async execute(_id, p) {
      checkComment(p.comment);
      const item = resolvePaperItem(ctx, p.item_key);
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
      "Replace or append to the comment of an existing annotation (key from get_annotations).",
    parameters: Type.Object({
      annotation_key: Type.String(),
      comment: Type.String({ description: COMMENT_STYLE }),
      mode: Type.Optional(Type.Union([Type.Literal("replace"), Type.Literal("append")])),
    }),
    async execute(_id, p) {
      checkComment(p.comment);
      const target = resolvePaperItem(ctx);
      const ann = Zotero.Items.getByLibraryAndKey(ctx.paper.libraryID, p.annotation_key);
      assertEditablePaperAnnotation(ann, target, "修改");
      await updateAnnotationComment(
        ctx.paper.libraryID,
        p.annotation_key,
        p.comment,
        p.mode || "append",
      );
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
      "Soft-delete an existing annotation in the current paper (moves it to Zotero Trash, recoverable). Confirm the key with get_annotations first; only use when the user explicitly asks to remove it or the annotation is clearly wrong or duplicated.",
    parameters: Type.Object({
      annotation_key: Type.String({ description: "Annotation key from get_annotations" }),
    }),
    executionMode: "sequential",
    async execute(_id, p) {
      const target = resolvePaperItem(ctx);
      const ann = Zotero.Items.getByLibraryAndKey(ctx.paper.libraryID, p.annotation_key);
      assertEditablePaperAnnotation(ann, target, "删除");
      const r = await deleteAnnotation(ctx.paper.libraryID, p.annotation_key);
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

  const goToPage = tool({
    name: "go_to_page",
    label: "跳转页面",
    description: "Scroll the PDF reader of the current paper to a page so the user can see it.",
    parameters: Type.Object({ page: Type.Integer({ minimum: 1, description: "1-based page" }) }),
    async execute(_id, p) {
      const att = await getMainAttachment(resolvePaperItem(ctx));
      if (!att) throw new Error("没有可打开的附件");
      const reader = await ensureReader(att.id);
      selectReaderTab(reader);
      await navigateToPage(reader, Math.max(0, p.page - 1));
      return ok(`Reader moved to page ${p.page}.`);
    },
  });

  return [highlight, updateComment, removeAnnotation, goToPage];
}
