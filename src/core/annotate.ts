import { colorRoles, readingColors } from "../shared/reading-colors";
/**
 * Create / update Zotero annotations from agent tool calls or the selection popup.
 */
import { getSettings } from "./config";
import { getMainAttachment, resolveAnnotation } from "./paper";
import {
  ensureReader,
  getPageCount,
  getPageData,
  getPageLabel,
  getCurrentPageIndex,
} from "./reader-utils";
import {
  findOverlappingAnnotations,
  parsePositionRects,
  type AnnotationOverlapSummary,
} from "./tools/annotation-guard";
import { buildCharIndex, findQuote, getRangeRects, pageOrder, type PdfChar } from "./text";
import { COMMENT_LIMIT, markdownToComment } from "../shared/note-format";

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

function aiTags(color?: string, extra?: string[]): { name: string }[] {
  const tag = getSettings().annotationTag.trim();
  const key = color?.trim().toLowerCase();
  const role =
    key && Object.hasOwn(colorRoles, key) ? colorRoles[key as keyof typeof colorRoles] : "";
  const cleaned = (extra || []).map((t) => t.trim()).filter(Boolean);
  return [...new Set([tag, role, ...cleaned].filter(Boolean))].map((name) => ({ name }));
}

async function pdfAttachmentOf(item: any): Promise<any> {
  const att = await getMainAttachment(item);
  if (!att?.isPDFAttachment?.()) throw new Error("该文献没有 PDF 附件，无法创建批注");
  return att;
}

interface Located {
  reader: any;
  attachment: any;
  pageIndex: number;
  start: number;
  end: number;
  chars: PdfChar[];
  rects: number[][];
  viewBox: number[];
}

async function locate(item: any, quote: string, page?: number): Promise<Located> {
  const attachment = await pdfAttachmentOf(item);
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

export function charsText(chars: PdfChar[], start: number, end: number): string {
  let s = "";
  for (let i = start; i <= end; i++) {
    const ch = chars[i];
    if (!ch || ch.ignorable) continue;
    s += ch.u ?? ch.c ?? "";
    if (i < end && (ch.spaceAfter || ch.lineBreakAfter)) s += " ";
  }
  return s.replace(/-\s(?=\p{Ll})/gu, "").trim();
}

export interface CreatedAnnotation {
  key: string;
  pageLabel: string;
  pageIndex: number;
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
  item: any,
  opts: {
    quote: string;
    page?: number;
    comment?: string;
    color?: string;
    type?: "highlight" | "underline";
    tags?: string[];
  },
): Promise<CreatedAnnotation> {
  const loc = await locate(item, opts.quote, opts.page);
  const top = loc.rects.reduce((m, r) => Math.max(m, r[3] ?? -Infinity), -Infinity);
  const pageHeight = (loc.viewBox[3] ?? 0) - (loc.viewBox[1] ?? 0);
  const text = charsText(loc.chars, loc.start, loc.end);
  const pageLabel = await getPageLabel(loc.reader, loc.pageIndex);
  const overlaps = findOverlappingAnnotations(
    { pageIndex: loc.pageIndex, rects: loc.rects },
    loc.attachment.getAnnotations?.() || [],
  );
  const json = {
    key: Zotero.DataObjectUtilities.generateKey(),
    type: opts.type === "underline" ? "underline" : "highlight",
    text,
    comment: markdownToComment(opts.comment || ""),
    color: resolveColor(opts.color),
    pageLabel,
    sortIndex: sortIndex(loc.pageIndex, loc.start, pageHeight - top),
    position: { pageIndex: loc.pageIndex, rects: loc.rects },
    tags: aiTags(opts.color, opts.tags),
  };
  await Zotero.Annotations.saveFromJSON(loc.attachment, json);
  return {
    key: json.key,
    pageLabel,
    pageIndex: loc.pageIndex,
    text,
    attachmentID: loc.attachment.id,
    overlaps,
  };
}

export async function createNoteAnnotation(
  item: any,
  opts: { comment: string; page?: number; nearText?: string; color?: string; tags?: string[] },
): Promise<CreatedAnnotation> {
  const attachment = await pdfAttachmentOf(item);
  let pageIndex: number;
  let rect: number[];
  let offset = 0;
  let reader: any;
  let viewBox: number[];
  if (opts.nearText) {
    const loc = await locate(item, opts.nearText, opts.page);
    reader = loc.reader;
    pageIndex = loc.pageIndex;
    viewBox = loc.viewBox;
    offset = loc.start;
    // Put the note in the page margin next to the matched line (left column → left margin).
    const r = loc.rects[0];
    const size = 22;
    let minX = Infinity;
    let maxX = -Infinity;
    for (const ch of loc.chars) {
      const rx1 = ch.rect[0];
      const rx2 = ch.rect[2];
      if (rx1 === undefined || rx2 === undefined) continue;
      minX = Math.min(minX, rx1, rx2);
      maxX = Math.max(maxX, rx1, rx2);
    }
    const vb0 = viewBox[0] ?? 0;
    const vb2 = viewBox[2] ?? 0;
    const mid = (vb0 + vb2) / 2;
    const r0 = r?.[0] ?? vb0;
    const r3 = r?.[3] ?? viewBox[3] ?? 0;
    const x = r0 < mid ? Math.max(vb0 + 2, minX - size - 4) : Math.min(vb2 - size - 2, maxX + 4);
    rect = [x, r3 - size, x + size, r3];
  } else {
    reader = await ensureReader(attachment.id);
    const count = await getPageCount(reader);
    pageIndex = Math.min(Math.max((opts.page ?? 1) - 1, 0), count - 1);
    viewBox = (await getPageData(reader, pageIndex)).viewBox;
    const vb0 = viewBox[0] ?? 0;
    const vb3 = viewBox[3] ?? 0;
    rect = [vb0 + 12, vb3 - 34, vb0 + 34, vb3 - 12];
  }
  rect = rect.map((v) => Math.round(v * 1000) / 1000);
  const pageLabel = await getPageLabel(reader, pageIndex);
  const json = {
    key: Zotero.DataObjectUtilities.generateKey(),
    type: "note",
    comment: markdownToComment(opts.comment),
    color: resolveColor(opts.color),
    pageLabel,
    sortIndex: sortIndex(pageIndex, offset, (viewBox[3] ?? 0) - (viewBox[1] ?? 0) - (rect[3] ?? 0)),
    position: { pageIndex, rects: [rect] },
    tags: aiTags(opts.color, opts.tags),
  };
  await Zotero.Annotations.saveFromJSON(attachment, json);
  return { key: json.key, pageLabel, pageIndex, text: "", attachmentID: attachment.id };
}

/** Highlight an already-located passage (e.g. the key sentence of an outline jump). */
export async function saveRegionHighlight(
  attachment: any,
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
  const json = {
    key: Zotero.DataObjectUtilities.generateKey(),
    type: "highlight",
    text: r.text,
    comment: markdownToComment(comment),
    color: resolveColor(color),
    pageLabel: r.pageLabel,
    sortIndex: sortIndex(r.pageIndex, r.start, (r.viewBox[3] ?? 0) - (r.viewBox[1] ?? 0) - top),
    position: { pageIndex: r.pageIndex, rects: r.rects },
    tags: tags
      ? [...new Set(tags.map((t) => t.trim()).filter(Boolean))].map((name) => ({ name }))
      : aiTags(color),
  };
  await Zotero.Annotations.saveFromJSON(attachment, json);
  return json.key;
}

/** Save the user's current text selection (from the reader popup) as a highlight. */
export async function saveSelectionAsHighlight(
  attachment: any,
  selection: { text: string; position: any; sortIndex?: string; pageLabel?: string },
  comment: string,
  color?: string,
  manual?: { type: "highlight" | "underline"; tags: string[] },
): Promise<string> {
  if (!selection.position) {
    throw new Error("当前选区无法映射为 PDF 批注位置（可复制结果或切回 PDF 视图标注）");
  }
  const pageIndex = selection.position?.pageIndex ?? 0;
  const json = {
    key: Zotero.DataObjectUtilities.generateKey(),
    type: manual?.type || "highlight",
    text: selection.text,
    comment: markdownToComment(comment),
    color: resolveColor(color),
    pageLabel: selection.pageLabel || String(pageIndex + 1),
    sortIndex: selection.sortIndex || sortIndex(pageIndex, 0, 0),
    position: selection.position,
    tags: manual ? manual.tags.map((name) => ({ name })) : aiTags(color),
  };
  await Zotero.Annotations.saveFromJSON(attachment, json);
  return json.key;
}

/** Create an image (area) annotation for a rendered region; Zotero renders its preview itself. */
export async function saveImageAnnotation(
  attachment: any,
  img: { pageIndex: number; pageLabel: string; rect?: number[]; pageView?: number[] },
  comment: string,
): Promise<string> {
  if (!img.rect || img.rect.length < 4 || !img.pageView || img.pageView.length < 4) {
    throw new Error("阅读模式自由截图无法直接保存为 PDF 图片批注，可直接用于 AI 提问或复制回答");
  }
  const settings = getSettings();
  const top = Math.max(0, Math.floor((img.pageView[3] ?? 0) - (img.rect[3] ?? 0)));
  const formatted = markdownToComment(comment);
  const json = {
    key: Zotero.DataObjectUtilities.generateKey(),
    type: "image",
    comment: formatted,
    color: resolveColor(),
    pageLabel: img.pageLabel,
    sortIndex: sortIndex(img.pageIndex, 0, top),
    position: { pageIndex: img.pageIndex, rects: [img.rect] },
    tags:
      formatted && settings.annotationTag.trim() ? [{ name: settings.annotationTag.trim() }] : [],
  };
  await Zotero.Annotations.saveFromJSON(attachment, json);
  return json.key;
}

export async function updateAnnotationComment(
  libraryID: number,
  key: string,
  comment: string,
  mode: "replace" | "append",
): Promise<void> {
  const ann = resolveAnnotation(key, libraryID);
  if (!ann) throw new Error(`找不到批注 ${key}`);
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
  ann.annotationComment = next;
  await ann.saveTx();
}

/** 软删除批注（移入 Zotero 回收站，可恢复），并返回已删除批注摘要及同页剩余重叠批注。 */
export async function deleteAnnotation(
  libraryID: number,
  key: string,
): Promise<DeletedAnnotationSummary> {
  const ann = resolveAnnotation(key, libraryID);
  if (!ann) throw new Error(`找不到批注 ${key}`);
  const pos = parsePositionRects(ann.annotationPosition);
  const pageLabel = ann.annotationPageLabel || (pos ? String(pos.pageIndex + 1) : "");
  const rawText = String(ann.annotationText ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const text = rawText.length > 80 ? `${rawText.slice(0, 80)}…` : rawText;
  const overlaps = pos
    ? findOverlappingAnnotations(pos, ann.parentItem?.getAnnotations?.() || [], key)
    : [];
  ann.deleted = true;
  await ann.saveTx();
  return { key, pageLabel, text, overlaps };
}
