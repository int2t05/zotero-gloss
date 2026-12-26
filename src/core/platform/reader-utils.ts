/**
 * Helpers around Zotero's reader internals (pdf.js document access, navigation).
 */
import type { PdfChar } from "../pdf/text";

export function waive<T = any>(x: any): T {
  return x?.wrappedJSObject ? x.wrappedJSObject : x;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function findReader(attachmentID: number): any {
  return Zotero.Reader._readers.find((r: any) => r.itemID === attachmentID) || null;
}

/** Find or open (in background) a reader for the attachment. */
export async function ensureReader(attachmentID: number): Promise<any> {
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
export function getPrimaryView(reader: any): any | null {
  try {
    return waive(waive(reader?._internalReader)?._primaryView) || null;
  } catch {
    return null;
  }
}

/** 获取阅读器主视图 iframe window（解包 Xray），用于跨上下文 cloneInto 与 canvas 操作。 */
export function getViewerWindow(reader: any): any | null {
  try {
    return waive(getPrimaryView(reader)?._iframeWindow) || null;
  } catch {
    return null;
  }
}

export async function getPdfApp(reader: any): Promise<any> {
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

const pageDataCache = new WeakMap<any, Map<number, PageData>>();
const pageDataInflight = new WeakMap<any, Map<number, Promise<PageData>>>();

export async function getPageData(reader: any, pageIndex: number): Promise<PageData> {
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
      data.viewBox = Array.from(page.view as number[]);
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

export async function getPageCount(reader: any): Promise<number> {
  const app = await getPdfApp(reader);
  return waive(app.pdfDocument).numPages;
}

export async function getPageLabel(reader: any, pageIndex: number): Promise<string> {
  try {
    const app = await getPdfApp(reader);
    const labels = await waive(app.pdfDocument).getPageLabels();
    if (labels?.[pageIndex]) return String(labels[pageIndex]);
  } catch {
    // ignore
  }
  return String(pageIndex + 1);
}

export function getSdtView(reader: any): any | null {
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

export function isReadingModeEnabled(reader: any): boolean {
  return !!getSdtView(reader);
}

export function getReadingModeButton(reader: any): HTMLElement | null {
  try {
    const btn = reader?._iframeWindow?.document?.getElementById(
      "readingMode",
    ) as HTMLElement | null;
    return btn && (btn as any).isConnected ? btn : null;
  } catch {
    return null;
  }
}

export function toggleReadingMode(reader: any): boolean {
  const btn = getReadingModeButton(reader) as (HTMLElement & { disabled?: boolean }) | null;
  if (!btn || btn.disabled) return false;
  btn.click();
  return true;
}

export function getCurrentPageIndex(reader: any): number | null {
  const sdt = getSdtView(reader);
  if (sdt && typeof sdt._getVisiblePageIndex === "function") {
    try {
      const idx = sdt._getVisiblePageIndex();
      if (typeof idx === "number" && idx >= 0) return idx;
    } catch {
      // fall back to base PDF view
    }
  }
  try {
    const app = waive(getViewerWindow(reader)?.PDFViewerApplication);
    return app.pdfViewer.currentPageNumber - 1;
  } catch {
    return null;
  }
}

export async function navigateToPage(reader: any, pageIndex: number): Promise<void> {
  const sdt = getSdtView(reader);
  if (sdt && typeof sdt.navigate === "function") {
    const irWin = waive(reader._iframeWindow);
    sdt.navigate(Components.utils.cloneInto({ pageIndex }, irWin));
    return;
  }
  const app = await getPdfApp(reader);
  app.pdfViewer.currentPageNumber = pageIndex + 1;
}

export function selectReaderTab(reader: any): void {
  try {
    if (reader.tabID) Zotero.getMainWindow()?.Zotero_Tabs.select(reader.tabID);
  } catch {
    // ignore
  }
}
