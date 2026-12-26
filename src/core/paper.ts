/**
 * Access to papers in the Zotero library: identity, metadata, page-aware full
 * text (cached), and annotations.
 */
import { cachedPdf } from "./mineru";
import { findReader, getCurrentPageIndex } from "./platform/reader-utils";
import { detectHeadings, type Heading } from "./text";

export interface PaperRef {
  libraryID: number;
  /** Key of the top-level item (regular item, or standalone attachment). */
  itemKey: string;
}

export interface PaperText {
  pages: string[];
  headings: Heading[];
  totalPages: number;
  source: "mineru" | "pdf" | "fulltext" | "none";
}

export function paperKey(ref: PaperRef): string {
  return `${ref.libraryID}/${ref.itemKey}`;
}

/** Top-level item for any item (attachment → parent, annotation → paper). */
export function topLevelItem(item: any): any {
  let it = item;
  if (it?.isAnnotation?.()) it = it.parentItem;
  if (it && (it.isAttachment?.() || it.isNote?.()) && it.parentItem) it = it.parentItem;
  return it;
}

export function refFromItem(item: any): PaperRef | null {
  const top = topLevelItem(item);
  if (!top || top.isNote?.()) return null;
  return { libraryID: top.libraryID, itemKey: top.key };
}

export function getItem(ref: PaperRef): any {
  return Zotero.Items.getByLibraryAndKey(ref.libraryID, ref.itemKey) || null;
}

function findByKeyAcrossLibraries(rawKey: string, defaultLibraryID: number) {
  const key = rawKey.trim().replace(/^.*\//, "");
  let item = Zotero.Items.getByLibraryAndKey(defaultLibraryID, key);
  if (!item) {
    for (const lib of Zotero.Libraries.getAll()) {
      item = Zotero.Items.getByLibraryAndKey(lib.libraryID, key);
      if (item) break;
    }
  }
  return item || null;
}

export function resolveItemKey(itemKey: string, defaultLibraryID: number): any {
  const item = findByKeyAcrossLibraries(itemKey, defaultLibraryID);
  return item ? topLevelItem(item) : null;
}

export function resolveAnnotation(annotationKey: string, defaultLibraryID: number): any {
  const item = findByKeyAcrossLibraries(annotationKey, defaultLibraryID);
  return item?.isAnnotation?.() ? item : null;
}

/** Best readable attachment of a paper (PDF preferred). */
export async function getMainAttachment(item: any): Promise<any> {
  if (!item) return null;
  if (item.isAttachment()) return item;
  const ids: number[] = item.getAttachments();
  const atts = Zotero.Items.get(ids).filter((a: any) => !a.deleted);
  const pdf = atts.find((a: any) => a.isPDFAttachment?.() && a.isFileAttachment());
  if (pdf) return pdf;
  try {
    const best = await item.getBestAttachment();
    if (best) return best;
  } catch {
    // ignore
  }
  return atts.find((a: any) => a.isFileAttachment()) || null;
}

export function creatorsString(item: any, max = 6): string {
  const creators = item.getCreators?.() || [];
  const names = creators
    .slice(0, max)
    .map((c: any) => (c.firstName ? `${c.firstName} ${c.lastName}` : c.lastName));
  if (creators.length > max) names.push("et al.");
  return names.join(", ");
}

export function paperTitle(item: any): string {
  return item?.getDisplayTitle?.() || item?.getField?.("title") || "(untitled)";
}

export function paperMetadata(item: any): Record<string, string> {
  const get = (f: string) => {
    try {
      return item.getField(f) || "";
    } catch {
      return "";
    }
  };
  const meta: Record<string, string> = {
    itemKey: item.key,
    libraryID: String(item.libraryID),
    title: paperTitle(item),
    itemType: Zotero.ItemTypes.getName(item.itemTypeID),
    authors: creatorsString(item),
    year: get("year") || (get("date") || "").slice(0, 4),
    venue:
      get("publicationTitle") ||
      get("proceedingsTitle") ||
      get("conferenceName") ||
      get("publisher") ||
      get("repository"),
    DOI: get("DOI"),
    url: get("url"),
    abstract: get("abstractNote"),
  };
  const tags = (item.getTags?.() || []).map((t: any) => t.tag);
  if (tags.length) meta["tags"] = tags.join(", ");
  for (const k of Object.keys(meta)) if (!meta[k]) delete meta[k];
  return meta;
}

// ---------------------------------------------------------------------------
// Full text

const textCache = new Map<number, { at: number; text: PaperText }>();
const textInflight = new Map<number, Promise<PaperText>>();
const CACHE_MAX = 12;

export async function getPaperText(item: any): Promise<PaperText> {
  const att = await getMainAttachment(item);
  if (!att) return { pages: [], headings: [], totalPages: 0, source: "none" };
  if (att.isPDFAttachment?.()) {
    const pages = await cachedPdf(att);
    if (pages)
      return { pages, totalPages: pages.length, source: "mineru", headings: detectHeadings(pages) };
  }
  const cached = textCache.get(att.id);
  if (cached) {
    cached.at = Date.now();
    return cached.text;
  }
  const pending = textInflight.get(att.id);
  if (pending) return pending;

  const task = (async (): Promise<PaperText> => {
    let result: PaperText;
    if (att.isPDFAttachment?.()) {
      const r = await Zotero.PDFWorker.getFullText(att.id, null, true);
      const pages = String(r.text || "")
        .split("\f")
        .map((p: string) => p.replace(/\n{3,}/g, "\n\n").trim());
      result = {
        pages,
        headings: detectHeadings(pages),
        totalPages: r.totalPages || pages.length,
        source: "pdf",
      };
    } else {
      let text = "";
      try {
        text = (await att.attachmentText) || "";
      } catch (e) {
        Zotero.logError(e);
      }
      // No real pages: chunk into ~3000 char pseudo-pages
      const pages: string[] = [];
      for (let i = 0; i < text.length; i += 3000) pages.push(text.slice(i, i + 3000));
      result = {
        pages,
        headings: detectHeadings(pages),
        totalPages: pages.length,
        source: text ? "fulltext" : "none",
      };
    }
    textCache.set(att.id, { at: Date.now(), text: result });
    if (textCache.size > CACHE_MAX) {
      const oldest = [...textCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) textCache.delete(oldest[0]);
    }
    return result;
  })();

  textInflight.set(att.id, task);
  try {
    return await task;
  } finally {
    textInflight.delete(att.id);
  }
}

export interface ReadingContextLike {
  refresh(): void;
  get(): { ref: PaperRef; attachmentID: number | null } | null;
}

export interface ContextAttachmentLike {
  id: number;
  key: string;
  libraryID: number;
  deleted?: boolean;
  parentItem?: { key?: string } | null;
  isAttachment(): boolean;
  getAnnotations(): readonly {
    key: string;
    deleted?: boolean;
    annotationIsExternal?: boolean;
    annotationComment?: string;
    parentID?: number;
    parentItem?: { parentID?: number };
    isAnnotation?(): boolean;
    isEditable?(): boolean;
    saveTx(): Promise<unknown>;
  }[];
}

/** 解析并校验当前上下文对应的论文附件，防止异步期间切换论文或附件失效。 */
export async function resolveContextAttachment(
  context: ReadingContextLike,
): Promise<{ ref: PaperRef; attachment: ContextAttachmentLike }> {
  context.refresh();
  const ctx = context.get();
  if (!ctx) throw new Error("请先打开论文");
  const attachment = ctx.attachmentID
    ? Zotero.Items.get(ctx.attachmentID)
    : await getMainAttachment(getItem(ctx.ref));
  if (
    ctx !== context.get() ||
    !attachment ||
    attachment.deleted ||
    !attachment.isAttachment?.() ||
    attachment.libraryID !== ctx.ref.libraryID ||
    (attachment.parentItem || attachment).key !== ctx.ref.itemKey
  ) {
    throw new Error("未找到当前论文附件");
  }
  return { ref: ctx.ref, attachment };
}

/** 读取指定附件单页正文；未传页码时优先取阅读器当前页，并夹紧到合法页码范围。 */
export async function readPaperPage(
  attachment: Pick<ContextAttachmentLike, "id" | "isAttachment"> & {
    isPDFAttachment?(): boolean;
    isFileAttachment?(): boolean;
    attachmentText?: Promise<string>;
  },
  number?: number,
): Promise<{ text: string; number: number; total: number }> {
  const pdf = await getPaperText(attachment);
  const reader = findReader(attachment.id);
  const current = reader ? getCurrentPageIndex(reader) : null;
  if (!pdf.pages.length) throw new Error("此附件没有可读取的正文");
  const rawIndex =
    typeof number === "number" && Number.isFinite(number) ? Math.trunc(number) - 1 : (current ?? 0);
  const index = Math.max(0, Math.min(pdf.pages.length - 1, rawIndex));
  return { text: pdf.pages[index] ?? "", number: index + 1, total: pdf.pages.length };
}

// ---------------------------------------------------------------------------
// Annotations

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

export async function getAnnotations(item: any): Promise<AnnotationInfo[]> {
  const out: AnnotationInfo[] = [];
  const atts = item.isAttachment() ? [item] : Zotero.Items.get(item.getAttachments());
  for (const att of atts) {
    if (att.deleted || !att.isFileAttachment?.()) continue;
    for (const a of att.getAnnotations()) {
      if (a.deleted) continue;
      let pageIndex: number | null = null;
      try {
        pageIndex = JSON.parse(a.annotationPosition).pageIndex ?? null;
      } catch {
        // ignore
      }
      out.push({
        key: a.key,
        type: a.annotationType,
        text: a.annotationText || "",
        comment: a.annotationComment || "",
        color: a.annotationColor || "",
        page: a.annotationPageLabel || (pageIndex !== null ? String(pageIndex + 1) : ""),
        pageIndex,
        tags: a.getTags().map((t: any) => t.tag),
        dateModified: a.dateModified,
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
