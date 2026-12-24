import { COMMENT_LIMIT, markdownToComment } from "../shared/note-format";
import { getSettings } from "./config";
import { charsText, saveRegionHighlight } from "./annotate";
import { getPageData, getPageLabel } from "./reader-utils";
import { flattenOutline, sectionDefs, type PaperOutline } from "./outline-schema";
import { buildCharIndex, findUniqueMatch, getRangeRects, normalizeForMatch } from "./text";
import {
  AI_ASSIST_TAG,
  buildOrthogonalTags,
  normalizeTag,
  readingColors,
  ROLE_COLORS,
  SECTION_COLORS,
} from "../shared/reading-colors";

function aiTag(): string {
  return normalizeTag(getSettings().annotationTag) || AI_ASSIST_TAG;
}

function hasAiTag(ann: { getTags?: () => Array<{ tag?: string }> }, tag: string): boolean {
  return ann.getTags?.().some((t) => t.tag === tag) ?? false;
}

type Highlight = Parameters<typeof saveRegionHighlight>[1] & {
  color: string;
  tags: string[];
  comment: string;
  existingKey?: string;
};

function positionKey(page: number, rects: number[][]): string {
  return page + "|" + rects.map((r) => r.map((n) => Math.round(n * 10)).join(",")).join("|");
}

/** 批量写入仅接受页内唯一的完整原文，拒绝模糊、重复和仅有页码的定位。 */
export async function prepareImport(reader: any, outline: PaperOutline) {
  const attachment = Zotero.Items.get(reader.itemID);
  if (!attachment?.isPDFAttachment() || !attachment.isEditable())
    throw new Error("当前 PDF 不允许添加批注");
  const colors = readingColors(getSettings().readingColors);
  const tag = aiTag();
  const sectionTitles = new Map(sectionDefs(outline.kind).map((def) => [def.key, def.title]));
  const existingKeys = new Map<string, any>();
  for (const ann of attachment.getAnnotations()) {
    if (ann.annotationType !== "highlight") continue;
    try {
      const pos = JSON.parse(ann.annotationPosition);
      if (pos?.rects) existingKeys.set(positionKey(pos.pageIndex, pos.rects), ann);
    } catch {
      /* 跳过无法解析的批注坐标 */
    }
  }
  const items = new Map<string, Highlight>();
  const pages = new Map<number, ReturnType<typeof buildCharIndex>>();
  const labels = new Map<number, string>();
  let skipped = 0,
    merged = 0,
    existing = 0;
  for (const { node, section } of flattenOutline(outline)) {
    const role =
      (section === "abstract" && ROLE_COLORS[node.title]) || SECTION_COLORS[section] || "blue";
    for (const anchor of node.anchors) {
      const pageIndex = anchor.page - 1;
      const quote = normalizeForMatch(anchor.quote || "");
      if (anchor.figure || !Number.isInteger(pageIndex) || pageIndex < 0 || quote.length < 4) {
        skipped++;
        continue;
      }
      let pageData: Awaited<ReturnType<typeof getPageData>>;
      try {
        pageData = await getPageData(reader, pageIndex);
      } catch {
        skipped++;
        continue;
      }
      const { chars, viewBox } = pageData;
      let index = pages.get(pageIndex);
      if (!index) {
        index = buildCharIndex(chars);
        pages.set(pageIndex, index);
      }
      const pos = findUniqueMatch(index.text, quote);
      if (pos < 0) {
        skipped++;
        continue;
      }
      const start = index.map[pos],
        end = index.map[pos + quote.length - 1];
      if (start === undefined || end === undefined) {
        skipped++;
        continue;
      }
      const rects = getRangeRects(chars, start, end);
      if (
        !rects.length ||
        rects.some((r) => {
          const [x0, y0, x1, y1] = r;
          return (
            !r.every(Number.isFinite) ||
            x0 === undefined ||
            y0 === undefined ||
            x1 === undefined ||
            y1 === undefined ||
            x0 >= x1 ||
            y0 >= y1
          );
        })
      ) {
        skipped++;
        continue;
      }
      const key = positionKey(pageIndex, rects);
      const comment = (anchor.comment?.trim() || node.summary?.trim() || node.title || "").slice(
        0,
        COMMENT_LIMIT,
      );
      const old = existingKeys.get(key);
      if (
        old &&
        (!comment ||
          old.annotationComment?.trim() ||
          old.annotationIsExternal ||
          !old.isEditable?.() ||
          !hasAiTag(old, tag))
      ) {
        existing++;
        continue;
      }
      const sectionLabel = node.sectionRef || sectionTitles.get(section) || section;
      const tags = buildOrthogonalTags({
        ...(sectionLabel ? { section: sectionLabel } : {}),
        ...(node.evidenceType ? { evidence: node.evidenceType } : {}),
        actions: [tag],
      });
      const prior = items.get(key);
      if (prior) {
        for (const tag of tags) {
          if (!prior.tags.includes(tag)) prior.tags.push(tag);
        }
        if (comment && !prior.comment.split("\n").includes(comment)) {
          const combined = [prior.comment, comment].filter(Boolean).join("\n");
          if (combined.length <= COMMENT_LIMIT) prior.comment = combined;
        }
        merged++;
        continue;
      }
      let pageLabel = labels.get(pageIndex);
      if (pageLabel === undefined) {
        pageLabel = await getPageLabel(reader, pageIndex);
        labels.set(pageIndex, pageLabel);
      }
      items.set(key, {
        pageIndex,
        rects,
        viewBox,
        start,
        pageLabel,
        text: charsText(chars, start, end),
        comment,
        ...(old?.key ? { existingKey: old.key } : {}),
        color: colors[role] ?? colors["blue"] ?? "#a28ae5",
        tags,
      });
    }
  }
  const updates = [...items.values()].filter((item) => item.existingKey).length;
  return { attachment, items: [...items.values()], tag, updates, skipped, existing, merged };
}

export async function saveImport(plan: Awaited<ReturnType<typeof prepareImport>>): Promise<number> {
  const tag = plan.tag;
  let failed = 0;
  for (const item of plan.items) {
    try {
      if (item.existingKey) {
        const ann = Zotero.Items.getByLibraryAndKey(plan.attachment.libraryID, item.existingKey);
        if (
          !ann ||
          ann.deleted ||
          ann.parentID !== plan.attachment.id ||
          ann.annotationIsExternal ||
          !ann.isEditable() ||
          ann.annotationComment?.trim() ||
          !hasAiTag(ann, tag)
        ) {
          failed++;
          continue;
        }
        ann.annotationComment = markdownToComment(item.comment);
        await ann.saveTx();
      } else {
        await saveRegionHighlight(plan.attachment, item, item.color, item.tags, item.comment);
      }
    } catch (e) {
      failed++;
      Zotero.logError(e);
    }
  }
  return failed;
}
