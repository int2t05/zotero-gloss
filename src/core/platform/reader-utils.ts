/**
 * Helpers around Zotero's reader internals (pdf.js document access, navigation).
 */
import type { PdfChar } from "../pdf/text";

export type ZoteroViewerWindow = Window & { PDFViewerApplication?: ZoteroPdfApp };

export function waive<T>(x: T): T {
  const wrapped = (x as { wrappedJSObject?: T } | null | undefined)?.wrappedJSObject;
  return wrapped ? wrapped : x;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function findReader(attachmentID: number): ZoteroReader | null {
  return Zotero.Reader._readers.find((r) => r.itemID === attachmentID) || null;
}

export function findReaderForPaper(ref: {
  libraryID: number;
  itemKey: string;
}): ZoteroReader | null {
  return (
    Zotero.Reader._readers.find((reader) => {
      const att = Zotero.Items.get(reader.itemID);
      if (!att || att.deleted) return false;
      const paper = att.parentItem || att;
      return !paper.deleted && paper.libraryID === ref.libraryID && paper.key === ref.itemKey;
    }) ?? null
  );
}

/** Find or open (in background) a reader for the attachment. */
export async function ensureReader(attachmentID: number): Promise<ZoteroReader> {
  let reader = findReader(attachmentID);
  if (!reader) {
    await Zotero.Reader.open(attachmentID, null, { openInBackground: true });
    for (let i = 0; i < 100 && !reader; i++) {
      reader = findReader(attachmentID);
      if (!reader) await sleep(100);
    }
  }
  if (!reader) throw new Error("无法打开 PDF 阅读器");
  await reader._initPromise;
  return reader;
}

/** 获取阅读器主视图（解包 Xray）。 */
export function getPrimaryView(
  reader: ZoteroReader | null | undefined,
): ZoteroReaderPrimaryView | null {
  try {
    return waive(waive(reader?._internalReader)?._primaryView) || null;
  } catch {
    return null;
  }
}

/** 获取阅读器主视图 iframe window（解包 Xray），用于跨上下文 cloneInto 与 canvas 操作。 */
export function getViewerWindow(
  reader: ZoteroReader | null | undefined,
): ZoteroViewerWindow | null {
  try {
    return waive(getPrimaryView(reader)?._iframeWindow) || null;
  } catch {
    return null;
  }
}

export async function getPdfApp(reader: ZoteroReader): Promise<ZoteroPdfApp> {
  for (let i = 0; i < 150; i++) {
    try {
      const win = getViewerWindow(reader);
      const app = waive(win?.PDFViewerApplication);
      if (app?.pdfDocument) return app;
    } catch {
      // not ready yet
    }
    await sleep(100);
  }
  throw new Error("PDF 文档尚未加载完成（只支持 PDF 附件）");
}

export interface PageData {
  chars: PdfChar[];
  viewBox: number[];
}

const pageDataCache = new WeakMap<ZoteroReader, Map<number, PageData>>();
const pageDataInflight = new WeakMap<ZoteroReader, Map<number, Promise<PageData>>>();

export async function getPageData(reader: ZoteroReader, pageIndex: number): Promise<PageData> {
  let cache = pageDataCache.get(reader);
  if (!cache) {
    cache = new Map();
    pageDataCache.set(reader, cache);
  }
  const hit = cache.get(pageIndex);
  if (hit) return hit;

  let inflight = pageDataInflight.get(reader);
  if (!inflight) {
    inflight = new Map();
    pageDataInflight.set(reader, inflight);
  }
  const pending = inflight.get(pageIndex);
  if (pending) return pending;

  const task = (async () => {
    const app = await getPdfApp(reader);
    if (!app.pdfDocument) throw new Error("PDF 文档尚未加载完成（只支持 PDF 附件）");
    const doc = waive(app.pdfDocument);
    // pdf.js forwards the argument to its worker (structured clone), so it must
    // live in the viewer's compartment rather than ours.
    const viewerWin = getViewerWindow(reader);
    const arg = Components.utils.cloneInto({ pageIndex }, viewerWin);
    const raw = waive(await doc.getPageData(arg));
    const data: PageData = JSON.parse(
      JSON.stringify({ chars: raw.chars || [], viewBox: raw.viewBox || null }),
    );
    if (!data.viewBox) {
      const page = waive(await doc.getPage(pageIndex + 1));
      data.viewBox = Array.from(page.view);
    }
    cache.set(pageIndex, data);
    return data;
  })();

  inflight.set(pageIndex, task);
  try {
    return await task;
  } finally {
    inflight.delete(pageIndex);
  }
}

export async function getPageCount(reader: ZoteroReader): Promise<number> {
  const app = await getPdfApp(reader);
  if (!app.pdfDocument) throw new Error("PDF 文档尚未加载完成（只支持 PDF 附件）");
  return waive(app.pdfDocument).numPages;
}

export async function getPageLabel(reader: ZoteroReader, pageIndex: number): Promise<string> {
  try {
    const app = await getPdfApp(reader);
    if (!app.pdfDocument) return String(pageIndex + 1);
    const labels = await waive(app.pdfDocument).getPageLabels();
    if (labels?.[pageIndex]) return String(labels[pageIndex]);
  } catch {
    // ignore
  }
  return String(pageIndex + 1);
}

export function getSdtView(reader: ZoteroReader | null | undefined): ZoteroReaderSdtView | null {
  try {
    const ir = waive(reader?._internalReader);
    const sdt = waive(ir?._primarySDTView);
    if (!sdt || sdt._destroyed) return null;
    if (!sdt._iframe?.isConnected) return null;
    return sdt;
  } catch {
    return null;
  }
}

export function isReadingModeEnabled(reader: ZoteroReader | null | undefined): boolean {
  return !!getSdtView(reader);
}

export function getReadingModeButton(reader: ZoteroReader | null | undefined): HTMLElement | null {
  try {
    const btn = reader?._iframeWindow?.document?.getElementById("readingMode") ?? null;
    return btn?.isConnected ? btn : null;
  } catch {
    return null;
  }
}

export function toggleReadingMode(reader: ZoteroReader | null | undefined): boolean {
  const btn = getReadingModeButton(reader) as (HTMLElement & { disabled?: boolean }) | null;
  if (!btn || btn.disabled) return false;
  btn.click();
  return true;
}

export function getCurrentPageIndex(reader: ZoteroReader | null | undefined): number | null {
  const sdt = getSdtView(reader);
  const getVisible = sdt?.["_getVisiblePageIndex"];
  if (typeof getVisible === "function") {
    try {
      const idx = (getVisible as () => unknown).call(sdt);
      if (typeof idx === "number" && idx >= 0) return idx;
    } catch {
      // fall back to base PDF view
    }
  }
  try {
    const app = waive(getViewerWindow(reader)?.PDFViewerApplication);
    const pageNum = app?.pdfViewer?.currentPageNumber;
    return typeof pageNum === "number" ? pageNum - 1 : null;
  } catch {
    return null;
  }
}

export async function navigateToPage(reader: ZoteroReader, pageIndex: number): Promise<void> {
  const sdt = getSdtView(reader);
  const navigate = sdt?.["navigate"];
  if (typeof navigate === "function") {
    const irWin = waive(reader._iframeWindow);
    (navigate as (position: unknown) => void).call(
      sdt,
      Components.utils.cloneInto({ pageIndex }, irWin ?? null),
    );
    return;
  }
  const app = await getPdfApp(reader);
  if (app.pdfViewer) app.pdfViewer.currentPageNumber = pageIndex + 1;
}

export function selectReaderTab(reader: ZoteroReader): void {
  try {
    if (reader.tabID) Zotero.getMainWindow()?.Zotero_Tabs?.select(reader.tabID);
  } catch {
    // ignore
  }
}
