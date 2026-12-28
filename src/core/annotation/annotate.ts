import { buildOrthogonalTags, normalizeTag, readingColors } from "../../shared/reading-colors";
/**
 * Read / create / update / soft-delete Zotero annotations from agent tool calls
 * or the selection popup.
 */
import { getSettings } from "../platform/config";
import { findByKeyAcrossLibraries, getMainAttachment } from "../pdf/paper";
import {
  ensureReader,
  getPageCount,
  getPageData,
  getPageLabel,
  getCurrentPageIndex,
} from "../platform/reader-utils";
import {
  assertEditablePaperAnnotation,
  findOverlappingAnnotations,
  isDisallowedTag,
  parsePositionRects,
  summarizeText,
  type AnnotationLike,
  type AnnotationOverlapSummary,
  type PaperTargetLike,
} from "./annotation-guard";
import {
  buildCharIndex,
  charsText,
  findQuote,
  getRangeRects,
  pageOrder,
  type PdfChar,
} from "../pdf/text";
import { COMMENT_LIMIT, markdownToComment } from "../../shared/note-format";

export interface AnnotationInfo {
  key: string;
  type: string;
  text: string;
  comment: string;
  color: string;
  page: string;
  pageIndex: number | null;
  tags: string[];
  dateModified: string;
}

export function resolveAnnotation(
  annotationKey: string,
  defaultLibraryID: number,
): ZoteroItem | null {
  const item = findByKeyAcrossLibraries(annotationKey, defaultLibraryID);
  return item?.isAnnotation?.() ? item : null;
}

type ZoteroAnnotationItem = ZoteroItem & { dateModified?: string };
type AnnotationTarget =
  | ZoteroItem
  | {
      deleted?: boolean;
      isAttachment(): boolean;
      isFileAttachment?(): boolean;
      getAttachments?(): number[];
      getAnnotations?(): ZoteroAnnotationItem[];
    };

export async function getAnnotations(item: AnnotationTarget): Promise<AnnotationInfo[]> {
  const out: AnnotationInfo[] = [];
  const atts: AnnotationTarget[] = item.isAttachment()
    ? [item]
    : Zotero.Items.get(item.getAttachments?.() ?? []);
  for (const att of atts) {
    if (att.deleted || !att.isFileAttachment?.()) continue;
    for (const a of att.getAnnotations?.() ?? []) {
      if (a.deleted) continue;
      let pageIndex: number | null = null;
      try {
        const parsed: unknown = JSON.parse(a.annotationPosition || "");
        if (
          parsed &&
          typeof parsed === "object" &&
          "pageIndex" in parsed &&
          typeof parsed.pageIndex === "number"
        ) {
          pageIndex = parsed.pageIndex;
        }
      } catch {
        // ignore
      }
      out.push({
        key: a.key,
        type: a.annotationType || "",
        text: a.annotationText || "",
        comment: a.annotationComment || "",
        color: a.annotationColor || "",
        page: a.annotationPageLabel || (pageIndex !== null ? String(pageIndex + 1) : ""),
        pageIndex,
        tags: a.getTags().map((t) => t.tag),
        dateModified: (a as ZoteroAnnotationItem).dateModified ?? "",
      });
    }
  }
  out.sort(
    (a, b) =>
      (a.pageIndex ?? 9999) - (b.pageIndex ?? 9999) ||
      String(a.dateModified || "").localeCompare(String(b.dateModified || "")),
  );
  return out;
}

export function resolveColor(color?: string): string {
  if (!color) return getSettings().annotationColor || "#a28ae5";
  const c = color.trim().toLowerCase();
  const palette = readingColors(getSettings().readingColors);
  const resolved = Object.hasOwn(palette, c) ? palette[c] : undefined;
  if (resolved !== undefined) return resolved;
  if (/^#[0-9a-f]{6}$/.test(c)) return c;
  return getSettings().annotationColor || "#a28ae5";
}

export function sortIndex(pageIndex: number, charOffset: number, top: number): string {
  return [
    String(pageIndex).slice(0, 5).padStart(5, "0"),
    String(charOffset).slice(0, 6).padStart(6, "0"),
    String(Math.max(0, Math.floor(top)))
      .slice(0, 5)
      .padStart(5, "0"),
  ].join("|");
}

function aiTags(extra?: string[]): { name: string }[] {
  return buildOrthogonalTags({
    ...(extra ? { extra } : {}),
    includeAiTag: getSettings().annotationTag,
  }).map((name) => ({ name }));
}

/** 统计未删除批注的当前页数量与全文总数（均包含本次新创建的批注）。 */
export function countAnnotationDensity(
  existing: readonly { deleted?: boolean; annotationPosition?: string; isAnnotation?(): boolean }[],
  pageIndex: number,
): { pageCount: number; totalCount: number } {
  let pageCount = 1;
  let totalCount = 1;
  for (const ann of existing) {
    if (!ann || ann.deleted) continue;
    if (ann.isAnnotation && !ann.isAnnotation()) continue;
    totalCount++;
    const pos = parsePositionRects(ann.annotationPosition);
    if (pos && pos.pageIndex === pageIndex) pageCount++;
  }
  return { pageCount, totalCount };
}

async function pdfAttachmentOf(item: ZoteroItem): Promise<ZoteroItem> {
  const att = await getMainAttachment(item);
  if (!att?.isPDFAttachment?.()) throw new Error("该文献没有 PDF 附件，无法创建批注");
  return att;
}

interface Located {
  reader: ZoteroReader;
  attachment: ZoteroItem;
  pageIndex: number;
  start: number;
  end: number;
  chars: PdfChar[];
  rects: number[][];
  viewBox: number[];
}

async function locate(attachment: ZoteroItem, quote: string, page?: number): Promise<Located> {
  const reader = await ensureReader(attachment.id);
  const count = await getPageCount(reader);
  if (typeof page === "number") {
    const targetPageIndex = page - 1;
    if (!Number.isInteger(page) || targetPageIndex < 0 || targetPageIndex >= count) {
      throw new Error(`指定页码 ${page} 超出范围（共 ${count} 页）。`);
    }
    const targetData = await getPageData(reader, targetPageIndex);
    if (targetData.chars.length) {
      const m = findQuote(targetData.chars, quote, buildCharIndex(targetData.chars));
      if (m) {
        return {
          reader,
          attachment,
          pageIndex: targetPageIndex,
          start: m[0],
          end: m[1],
          chars: targetData.chars,
          rects: getRangeRects(targetData.chars, m[0], m[1]),
          viewBox: targetData.viewBox,
        };
      }
    }
    // 显式指定页未命中时禁止跨页静默漂移，仅扫描其他页收集候选页提示。
    const candidates: string[] = [];
    for (let p = 0; p < count; p++) {
      if (p === targetPageIndex) continue;
      const data = await getPageData(reader, p);
      if (!data.chars.length) continue;
      if (findQuote(data.chars, quote, buildCharIndex(data.chars))) {
        const label = await getPageLabel(reader, p);
        candidates.push(label && label !== String(p + 1) ? `${p + 1} (${label})` : String(p + 1));
      }
    }
    if (candidates.length) {
      throw new Error(
        `第 ${page} 页未找到这段原文，禁止跨页静默定位。候选命中页：${candidates.join("、")}。请核对页码后重试。`,
      );
    }
    throw new Error(
      `第 ${page} 页未找到这段原文，且全文未命中候选页。请使用 paper_read / paper_search 返回的原文逐字复制（单页内的一句或几句话），不要改写或翻译。`,
    );
  }
  const hint = getCurrentPageIndex(reader);
  for (const pageIndex of pageOrder(count, hint)) {
    const data = await getPageData(reader, pageIndex);
    if (!data.chars.length) continue;
    const m = findQuote(data.chars, quote, buildCharIndex(data.chars));
    if (m) {
      const rects = getRangeRects(data.chars, m[0], m[1]);
      return {
        reader,
        attachment,
        pageIndex,
        start: m[0],
        end: m[1],
        chars: data.chars,
        rects,
        viewBox: data.viewBox,
      };
    }
  }
  throw new Error(
    "在 PDF 中没有找到这段原文。请使用 paper_read / paper_search 返回的原文逐字复制（单页内的一句或几句话），不要改写或翻译。",
  );
}

export interface CreatedAnnotation {
  key: string;
  pageLabel: string;
  pageIndex: number;
  pageCount: number;
  totalCount: number;
  text: string;
  attachmentID: number;
  overlaps?: AnnotationOverlapSummary[];
}

export interface DeletedAnnotationSummary {
  key: string;
  pageLabel: string;
  text: string;
  overlaps: AnnotationOverlapSummary[];
}

export async function createHighlight(
  item: ZoteroItem,
  opts: {
    quote: string;
    page?: number;
    comment?: string;
    color?: string;
    type?: "highlight" | "underline";
    tags?: string[];
  },
): Promise<CreatedAnnotation> {
  const attachment = await pdfAttachmentOf(item);
  // 保留 typeof 判断以兼容未提供 isEditable 的宿主或测试替身。
  if (typeof attachment.isEditable === "function" && attachment.isEditable() === false) {
    throw new Error("当前附件只读或不可编辑，无法创建批注");
  }
  const loc = await locate(attachment, opts.quote, opts.page);
  const top = loc.rects.reduce((m, r) => Math.max(m, r[3] ?? -Infinity), -Infinity);
  const pageHeight = (loc.viewBox[3] ?? 0) - (loc.viewBox[1] ?? 0);
  const text = charsText(loc.chars, loc.start, loc.end);
  const pageLabel = await getPageLabel(loc.reader, loc.pageIndex);
  const existing = loc.attachment.getAnnotations?.() || [];
  const overlaps = findOverlappingAnnotations(
    { pageIndex: loc.pageIndex, rects: loc.rects },
    existing,
  );
  const { pageCount, totalCount } = countAnnotationDensity(existing, loc.pageIndex);
  const json: ZoteroAnnotationJSON = {
    key: Zotero.DataObjectUtilities.generateKey(),
    type: opts.type === "underline" ? "underline" : "highlight",
    text,
    comment: markdownToComment(opts.comment || ""),
    color: resolveColor(opts.color),
    pageLabel,
    sortIndex: sortIndex(loc.pageIndex, loc.start, pageHeight - top),
    position: { pageIndex: loc.pageIndex, rects: loc.rects },
    tags: aiTags(opts.tags),
  };
  await Zotero.Annotations.saveFromJSON(loc.attachment, json);
  return {
    key: json.key,
    pageLabel,
    pageIndex: loc.pageIndex,
    pageCount,
    totalCount,
    text,
    attachmentID: loc.attachment.id,
    overlaps,
  };
}

/** Highlight an already-located passage (e.g. the key sentence of an outline jump). */
export async function saveRegionHighlight(
  attachment: ZoteroItem,
  r: {
    pageIndex: number;
    rects: number[][];
    text: string;
    start: number;
    viewBox: number[];
    pageLabel: string;
  },
  color?: string,
  tags?: string[],
  comment = "",
): Promise<string> {
  const top = r.rects.reduce((m, x) => Math.max(m, x[3] ?? -Infinity), -Infinity);
  const json: ZoteroAnnotationJSON = {
    key: Zotero.DataObjectUtilities.generateKey(),
    type: "highlight",
    text: r.text,
    comment: markdownToComment(comment),
    color: resolveColor(color),
    pageLabel: r.pageLabel,
    sortIndex: sortIndex(r.pageIndex, r.start, (r.viewBox[3] ?? 0) - (r.viewBox[1] ?? 0) - top),
    position: { pageIndex: r.pageIndex, rects: r.rects },
    tags: tags ? buildOrthogonalTags({ extra: tags }).map((name) => ({ name })) : aiTags(),
  };
  await Zotero.Annotations.saveFromJSON(attachment, json);
  return json.key;
}

/** Save the user's current text selection (from the reader popup) as a highlight. */
export async function saveSelectionAsHighlight(
  attachment: ZoteroItem,
  selection: {
    text: string;
    position: ZoteroAnnotationPosition | unknown;
    sortIndex?: string;
    pageLabel?: string;
  },
  comment: string,
  color?: string,
  manual?: { type: "highlight" | "underline"; tags: string[] },
): Promise<string> {
  if (!selection.position) {
    throw new Error("当前选区无法映射为 PDF 批注位置（可复制结果或切回 PDF 视图标注）");
  }
  const rawPos = selection.position;
  const pageIndex =
    rawPos &&
    typeof rawPos === "object" &&
    "pageIndex" in rawPos &&
    typeof rawPos.pageIndex === "number"
      ? rawPos.pageIndex
      : 0;
  const json: ZoteroAnnotationJSON = {
    key: Zotero.DataObjectUtilities.generateKey(),
    type: manual?.type || "highlight",
    text: selection.text,
    comment: markdownToComment(comment),
    color: resolveColor(color),
    pageLabel: selection.pageLabel || String(pageIndex + 1),
    sortIndex: selection.sortIndex || sortIndex(pageIndex, 0, 0),
    position: rawPos,
    tags: manual ? buildOrthogonalTags({ extra: manual.tags }).map((name) => ({ name })) : aiTags(),
  };
  await Zotero.Annotations.saveFromJSON(attachment, json);
  return json.key;
}

/** Create an image (area) annotation for a rendered region; Zotero renders its preview itself. */
export async function saveImageAnnotation(
  attachment: ZoteroItem,
  img: { pageIndex: number; pageLabel: string; rect?: number[]; pageView?: number[] },
  comment: string,
): Promise<string> {
  if (!img.rect || img.rect.length < 4 || !img.pageView || img.pageView.length < 4) {
    throw new Error(
      "当前截图缺少有效 PDF 区域信息，无法直接保存为 PDF 图片批注，可直接用于 AI 提问或复制回答",
    );
  }
  const settings = getSettings();
  const top = Math.max(0, Math.floor((img.pageView[3] ?? 0) - (img.rect[3] ?? 0)));
  const formatted = markdownToComment(comment);
  const json: ZoteroAnnotationJSON = {
    key: Zotero.DataObjectUtilities.generateKey(),
    type: "image",
    comment: formatted,
    color: resolveColor(),
    pageLabel: img.pageLabel,
    sortIndex: sortIndex(img.pageIndex, 0, top),
    position: { pageIndex: img.pageIndex, rects: [img.rect] },
    tags:
      formatted && normalizeTag(settings.annotationTag)
        ? [{ name: normalizeTag(settings.annotationTag) }]
        : [],
  };
  await Zotero.Annotations.saveFromJSON(attachment, json);
  return json.key;
}

export async function updateAnnotationComment(
  target: ZoteroItem,
  key: string,
  comment: string,
  mode: "replace" | "append",
): Promise<void> {
  const ann = editable(target, key);
  const formatted = markdownToComment(comment);
  const next =
    mode === "append" && ann.annotationComment
      ? `${ann.annotationComment}\n\n${formatted}`
      : formatted;
  const visibleLen = next
    .replace(/<\/?(b|i|sub|sup)>/g, "")
    .replace(/\s+/g, " ")
    .trim().length;
  if (mode === "append" && visibleLen > COMMENT_LIMIT) {
    throw new Error(
      `Combined comment would exceed ${COMMENT_LIMIT} characters (${visibleLen}). Use mode="replace" with a concise merged comment.`,
    );
  }
  await saveChanges(ann, { comment: next });
}

/** 软删除批注（移入 Zotero 回收站，可恢复），并返回已删除批注摘要及同页剩余重叠批注。 */
export async function deleteAnnotation(
  target: ZoteroItem,
  key: string,
): Promise<DeletedAnnotationSummary> {
  const ann = editable(target, key);
  const pos = parsePositionRects(ann.annotationPosition);
  const pageLabel = ann.annotationPageLabel || (pos ? String(pos.pageIndex + 1) : "");
  const text = summarizeText(ann.annotationText);
  const overlaps = pos
    ? findOverlappingAnnotations(pos, ann.parentItem?.getAnnotations?.() || [], key)
    : [];
  await softDelete(ann);
  return { key, pageLabel, text, overlaps };
}

export interface EditableAnnotationLike extends AnnotationLike {
  key: string;
  annotationComment?: string;
  saveTx(): Promise<unknown>;
}

export interface EditableAttachmentLike extends PaperTargetLike {
  getAnnotations(): readonly EditableAnnotationLike[];
}

export interface SoftDeleteBatchOptions {
  /** 删除前的人工确认回调；返回 false 时取消且不执行任何写入。 */
  confirm?: (count: number) => boolean;
  /** 确认后、写入前的二次上下文校验（防止确认期间切换论文）。 */
  beforeDelete?: () => Promise<void>;
}

export interface SoftDeleteBatchResult {
  cancelled: boolean;
  deleted: string[];
  failed: string[];
}

function findUniqueAnnotationByKey(
  attachment: EditableAttachmentLike,
  key: string,
  duplicateError: string,
): EditableAnnotationLike | undefined {
  const matches = attachment.getAnnotations().filter((a) => a.key === key);
  if (matches.length > 1) throw new Error(duplicateError);
  return matches[0];
}

/** 按去重后的 key 集合校验当前附件下全部目标批注存在、唯一、未删除、非外部且可编辑。 */
function resolveEditablePaperAnnotations(
  attachment: EditableAttachmentLike,
  keys: readonly string[],
): EditableAnnotationLike[] {
  const selected = new Set(keys);
  if (!selected.size) throw new Error("选择包含已变化或不可编辑的批注，请刷新");
  const all = attachment.getAnnotations();
  const items: EditableAnnotationLike[] = [];
  for (const key of selected) {
    const matches = all.filter((a) => a.key === key);
    if (matches.length !== 1) {
      throw new Error("选择包含已变化或不可编辑的批注，请刷新");
    }
    const ann = matches[0];
    assertEditablePaperAnnotation(ann, attachment, "删除");
    if (ann) items.push(ann);
  }
  return items;
}

/** 供 UI 修改当前附件批注评论：复用守卫并保留原始纯文本（不做 Markdown 转换）。 */
export async function editPaperAnnotationComment(
  attachment: EditableAttachmentLike,
  key: string,
  previous: string,
  comment: string,
): Promise<void> {
  const ann = findUniqueAnnotationByKey(attachment, key, "批注已变化，请刷新后重试");
  assertEditablePaperAnnotation(ann, attachment, "修改");
  if (!ann) throw new Error("仅可修改当前论文的可编辑批注");
  if ((ann.annotationComment || "") !== previous) {
    throw new Error("批注已变化，请刷新后重试");
  }
  // UI 评论编辑直接写回用户输入文本，避免改写已有纯文本或手写 HTML；AI 工具仍走 markdownToComment。
  ann.annotationComment = comment;
  await ann.saveTx();
}

/** 供划词浮卡向已有图片批注追加评语：找不到目标时返回 false 以便回退新建，找到后经守卫校验并转写 Markdown。 */
export async function appendPaperAnnotationComment(
  attachment: EditableAttachmentLike,
  key: string,
  markdown: string,
): Promise<boolean> {
  const ann = findUniqueAnnotationByKey(attachment, key, "批注已变化，请刷新后重试");
  if (!ann) return false;
  assertEditablePaperAnnotation(ann, attachment, "修改");
  // Zotero 批注评语仅渲染 b / i / sub / sup，须将 Markdown 与 LaTeX 转写为兼容 HTML。
  const comment = markdownToComment(markdown);
  ann.annotationComment = ann.annotationComment
    ? `${ann.annotationComment}\n\n${comment}`
    : comment;
  await ann.saveTx();
  return true;
}

/** 供 UI 批量软删除当前附件批注（置 deleted = true 并 saveTx，移入 Zotero 回收站，绝不调用 erase）。 */
export async function softDeletePaperAnnotations(
  attachment: EditableAttachmentLike,
  keys: readonly string[],
  options?: SoftDeleteBatchOptions,
): Promise<SoftDeleteBatchResult> {
  // 入口快照去重，避免确认框或异步校验间隙调用方原地改动 keys。
  const uniqueKeys = [...new Set(keys)];
  const initial = resolveEditablePaperAnnotations(attachment, uniqueKeys);
  if (options?.confirm && !options.confirm(initial.length)) {
    return { cancelled: true, deleted: [], failed: [] };
  }
  if (options?.beforeDelete) {
    await options.beforeDelete();
  }
  // 确认框和异步上下文校验期间批注状态可能变化，写入前再次通过守卫校验。
  const items = resolveEditablePaperAnnotations(attachment, uniqueKeys);
  const deleted: string[] = [];
  const failed: string[] = [];
  for (const item of items) {
    const prevDeleted = Boolean(item.deleted);
    try {
      item.deleted = true;
      await item.saveTx();
      deleted.push(item.key);
    } catch (err) {
      item.deleted = prevDeleted;
      if (typeof Zotero !== "undefined") Zotero.logError?.(err);
      failed.push(item.key);
    }
  }
  if (failed.length) {
    const prefix = deleted.length === 0 ? "未能将所选批注移入回收站" : "部分批注未能移入回收站";
    throw new Error(
      `${prefix}（成功 ${deleted.length} 条，失败 ${failed.length} 条：${failed.join("、")}），请刷新后重试`,
    );
  }
  return { cancelled: false, deleted, failed };
}

function editable(target: ZoteroItem, key: string): ZoteroItem {
  const ann = Zotero.Items.getByLibraryAndKey(target.libraryID, key);
  if (
    !ann ||
    ann.key !== key ||
    target.deleted ||
    ann.libraryID !== target.libraryID ||
    !ann.parentItem ||
    ann.parentItem.deleted ||
    ann.parentItem.parentItem?.deleted
  )
    throw Error("批注已变化，请刷新");
  assertEditablePaperAnnotation(ann, target, "修改");
  return ann;
}

export type AnnotationChange =
  | { action: "update"; key: string; color?: string; tags?: string[] }
  | { action: "merge"; key: string; into: string }
  | { action: "rebuild"; key: string; style: "highlight" | "underline" };

async function saveChanges(
  ann: ZoteroItem,
  patch: { color?: string; tags?: ZoteroTag[]; comment?: string },
): Promise<void> {
  const color = ann.annotationColor || "",
    comment = ann.annotationComment || "",
    tags = ann.getTags();
  try {
    if (patch.color !== undefined) ann.annotationColor = patch.color;
    if (patch.comment !== undefined) ann.annotationComment = patch.comment;
    if (patch.tags) ann.setTags(patch.tags);
    if ((await ann.saveTx()) === false) throw Error("未保存批注");
  } catch (error) {
    if (patch.color !== undefined) ann.annotationColor = color;
    if (patch.comment !== undefined) ann.annotationComment = comment;
    if (patch.tags) ann.setTags(tags);
    throw error;
  }
}

function isTextMarkup(ann: ZoteroItem): boolean {
  return ann.annotationType === "highlight" || ann.annotationType === "underline";
}

export async function changeAnnotation(
  target: ZoteroItem,
  change: AnnotationChange,
): Promise<string> {
  const source = editable(target, change.key);
  if (change.action === "update") {
    const { color, tags } = change;
    if (!color && !tags) throw Error("缺少颜色或标签");
    if (
      color &&
      !/^#[a-f0-9]{6}$/i.test(color) &&
      !Object.hasOwn(readingColors(getSettings().readingColors), color)
    )
      throw Error("无效颜色");
    const normalizedTags = tags ? [...new Set(tags.map(normalizeTag).filter(Boolean))] : undefined;
    if (normalizedTags) {
      const disallowed = normalizedTags.filter((tag) => isDisallowedTag(tag));
      if (disallowed.length) {
        throw Error(`不允许使用禁用标签（脉络或颜色同义词）：${disallowed.join("、")}`);
      }
    }
    await saveChanges(source, {
      ...(color ? { color: resolveColor(color) } : {}),
      ...(normalizedTags ? { tags: normalizedTags.map((tag) => ({ tag })) } : {}),
    });
    return source.key;
  }
  if (!isTextMarkup(source)) throw Error("仅支持合并或重建文字高亮或下划线批注");
  const parent = source.parentItem;
  if (!parent?.isPDFAttachment() || !source.annotationText) throw Error("缺少 PDF 原文");
  const before = snapshot(source);
  const tags = source.getTags();
  const attribution = [source.key, source.annotationPageLabel, source.annotationAuthorName]
    .filter(Boolean)
    .join(" · ");
  let destination: string;
  if (change.action === "merge") {
    const into = editable(target, change.into);
    if (into.key === source.key || into.parentID !== source.parentID)
      throw Error("须选择同一附件内的另一条批注");
    if (!isTextMarkup(into)) throw Error("仅支持合并到文字高亮或下划线批注");
    const targetText = into.annotationText;
    const existing = into.annotationComment || "";
    const parts = [attribution, source.annotationText, source.annotationComment].filter(
      (part): part is string =>
        !!part && part !== targetText && !`\n\n${existing}\n\n`.includes(`\n\n${part}\n\n`),
    );
    const comment = [existing, ...parts].filter(Boolean).join("\n\n");
    const current = into.getTags();
    const missing = tags.filter((t) => !current.some((x) => x.tag === t.tag));
    if (comment !== existing || missing.length) {
      if (comment.length > COMMENT_LIMIT) throw Error("合并后评论过长，保留来源，请人工整理");
      await saveChanges(into, { comment, tags: [...current, ...missing] });
    }
    const saved = editable(target, into.key);
    if (
      saved.parentID !== source.parentID ||
      saved.annotationText !== targetText ||
      (saved.annotationComment || "") !== comment ||
      [...current, ...missing].some((t) => !saved.getTags().some((x) => x.tag === t.tag))
    )
      throw Error(`目标 ${into.key} 校验失败，保留来源`);
    destination = into.key;
  } else if (change.action === "rebuild") {
    if (
      change.style === source.annotationType ||
      !source.annotationPosition ||
      !source.annotationSortIndex
    )
      throw Error("无需重建或缺少定位");
    const key = Zotero.DataObjectUtilities.generateKey();
    if (Zotero.Items.getByLibraryAndKey(source.libraryID, key)) throw Error("新 key 冲突");
    const comment = [source.annotationComment, attribution].filter(Boolean).join("\n\n");
    const color = resolveColor(source.annotationColor);
    const pageLabel = source.annotationPageLabel || "";
    await Zotero.Annotations.saveFromJSON(parent, {
      key,
      type: change.style,
      text: source.annotationText,
      comment,
      color,
      pageLabel,
      sortIndex: source.annotationSortIndex,
      position: JSON.parse(source.annotationPosition),
      tags: tags.map(({ tag }) => ({ name: tag })),
    });
    const created = editable(target, key);
    if (
      created.parentID !== source.parentID ||
      created.annotationType !== change.style ||
      created.annotationColor?.toLowerCase() !== color.toLowerCase() ||
      (created.annotationPageLabel || "") !== pageLabel ||
      created.annotationSortIndex !== source.annotationSortIndex ||
      !created.annotationPosition ||
      JSON.stringify(JSON.parse(created.annotationPosition)) !==
        JSON.stringify(JSON.parse(source.annotationPosition)) ||
      created.annotationText !== source.annotationText ||
      created.annotationComment !== comment ||
      tags.some((t) => !created.getTags().some((x) => x.tag === t.tag))
    )
      throw Error(`新批注 ${key} 校验失败，保留来源`);
    destination = key;
  } else throw Error("不支持的操作");
  try {
    const latest = editable(target, source.key);
    if (snapshot(latest) !== before) throw Error("来源已变化");
    await softDelete(latest);
  } catch (error) {
    throw Error(`目标 ${destination} 已保存，来源未能移入回收站：${error}`);
  }
  return destination;
}

function snapshot(ann: ZoteroItem): string {
  return JSON.stringify([
    ann.parentID,
    ann.annotationAuthorName,
    ann.annotationType,
    ann.annotationText,
    ann.annotationComment,
    ann.annotationPosition,
    ann.annotationPageLabel,
    ann.annotationSortIndex,
    ann.annotationColor,
    ann.getTags(),
  ]);
}

async function softDelete(ann: ZoteroItem): Promise<void> {
  ann.deleted = true;
  try {
    if ((await ann.saveTx()) === false) throw Error("未保存删除状态");
  } catch (error) {
    ann.deleted = false;
    throw error;
  }
}
