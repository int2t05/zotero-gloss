import { Type } from "@earendil-works/pi-ai";
import {
  createHighlight,
  createNoteAnnotation,
  deleteAnnotation,
  updateAnnotationComment,
} from "../annotate";
import { assertEditablePaperAnnotation, formatOverlapWarning } from "./annotation-guard";
import { getMainAttachment } from "../paper";
import { ensureReader, navigateToPage, selectReaderTab } from "../reader-utils";
import { commentProblems, COMMENT_LIMIT } from "../../shared/note-format";
import { ok, resolvePaperItem, tool, type Tool, type ToolContext } from "./common";

const COMMENT_STYLE = `Keep it short: ≤ ${COMMENT_LIMIT} characters, 1–3 plain sentences or ≤ 5 flat bullets. **bold**, *italic* and inline $…$ math are allowed (shown as Unicode); no headings, tables, code blocks, display math or nested lists. Put longer explanations in the chat reply instead.`;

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
    description:
      "yellow | red | green | blue | purple | magenta | orange | gray, or #rrggbb. Default: AI color.",
  }),
);
const tagsParam = Type.Optional(
  Type.Array(Type.String(), {
    description:
      "Optional tags to attach to the annotation (merged and deduplicated with AI/role tags).",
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
      page: Type.Optional(Type.Number({ description: "1-based page number where the quote is" })),
      comment: Type.Optional(
        Type.String({ description: `Comment attached to the highlight. ${COMMENT_STYLE}` }),
      ),
      color: colorParam,
      tags: tagsParam,
      style: Type.Optional(Type.Union([Type.Literal("highlight"), Type.Literal("underline")])),
      item_key: Type.Optional(
        Type.String({ description: "Other paper's item key; omit for current paper" }),
      ),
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
      const warning = formatOverlapWarning(r.overlaps ?? [], "create");
      const msg = `Created ${p.style || "highlight"} [${r.key}] on page ${r.pageLabel}: "${r.text.slice(0, 120)}"`;
      return ok(warning ? `${msg}\n${warning}` : msg, {
        key: r.key,
        page: r.pageLabel,
        pageLabel: r.pageLabel,
        pageNumber: r.pageIndex + 1,
        overlaps: r.overlaps ?? [],
      });
    },
  });

  const note = tool({
    name: "create_note_annotation",
    label: "创建便签批注",
    description:
      "Place a sticky-note annotation in the PDF with a comment. Positioned next to `near_text` (verbatim text from the paper) if given, otherwise at the top-left of `page`.",
    parameters: Type.Object({
      comment: Type.String({ description: COMMENT_STYLE }),
      page: Type.Optional(Type.Number({ description: "1-based page" })),
      near_text: Type.Optional(
        Type.String({ description: "Verbatim text to place the note next to" }),
      ),
      color: colorParam,
      tags: tagsParam,
      item_key: Type.Optional(Type.String()),
    }),
    executionMode: "sequential",
    async execute(_id, p) {
      checkComment(p.comment);
      const item = resolvePaperItem(ctx, p.item_key);
      const r = await createNoteAnnotation(item, {
        comment: p.comment,
        ...(p.page !== undefined ? { page: p.page } : {}),
        ...(p.near_text !== undefined ? { nearText: p.near_text } : {}),
        ...(p.color !== undefined ? { color: p.color } : {}),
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
      return ok(`Created note annotation [${r.key}] on page ${r.pageLabel}.`, {
        key: r.key,
        page: r.pageLabel,
        pageLabel: r.pageLabel,
        pageNumber: r.pageIndex + 1,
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
    parameters: Type.Object({ page: Type.Number({ description: "1-based page" }) }),
    async execute(_id, p) {
      const att = await getMainAttachment(resolvePaperItem(ctx));
      if (!att) throw new Error("没有可打开的附件");
      const reader = await ensureReader(att.id);
      selectReaderTab(reader);
      await navigateToPage(reader, Math.max(0, p.page - 1));
      return ok(`Reader moved to page ${p.page}.`);
    },
  });

  return [highlight, note, updateComment, removeAnnotation, goToPage];
}
