/**
 * 文章脉络侧栏内部共享常量与类型定义。
 */
import type { AnchorRegion } from "../outline";
import type { SdtStructure } from "../sdt-jump";

/** 导航栏宽度上下限（px）。 */
export const MIN_W = 200;
export const MAX_W = 640;
/** 非原生侧栏回退时尽量保留的最小 PDF 可视宽度（px）。 */
export const MIN_PDF_W = 380;

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Guide {
  raf: number;
  box: Box | null;
}

/** “显示全部重点”图层中的单条标记项。 */
export interface MarkItem {
  nodeId: string;
  region: AnchorRegion;
  focus: Box[];
  group: SVGElement;
  lines: SVGElement[];
}

export type ViewMode = "pdf" | "sdt";

export interface SdtTarget {
  blockEl: Element | null;
  focusRange: Range | null;
  /** true 表示 focusRange 由 Zotero 原生 toDisplayedRange 映射得到，可安全走 navigateToSelector。 */
  nativeRange?: boolean;
  pageFallback?: boolean;
}

export interface OutlinePdfPageView extends ZoteroPdfPageView {
  width?: number;
  pageLabel?: string;
}

export interface OutlinePdfViewer {
  currentPageNumber?: number;
  pagesCount?: number;
  currentScale?: number;
  currentScaleValue?: string | number;
  container?: HTMLElement | null;
  getPageView?(pageIndex: number): OutlinePdfPageView | undefined;
  _pages?: OutlinePdfPageView[];
  scrollPageIntoView?(params: {
    pageNumber: number;
    destArray?: unknown[];
    ignoreDestinationZoom?: boolean;
  }): void;
}

export interface OutlinePdfApp extends ZoteroPdfApp {
  pdfViewer?: OutlinePdfViewer;
}

export interface OutlinePrimaryView extends ZoteroReaderPrimaryView {
  _iframeWindow?: (Window & { PDFViewerApplication?: OutlinePdfApp }) | null;
  navigateToPosition?(position: unknown, options?: unknown): void;
}

export interface OutlineSdtView extends ZoteroReaderSdtView {
  _iframeDocument?: Document | null;
  _structure?: SdtStructure | null;
  scale?: number;
  toDisplayedRange?(selector: unknown): Range | null;
  _getPageStartElement?(pageIndex: number): Element | null;
  navigateToSelector?(selector: unknown, options?: unknown): void;
  navigate?(position: unknown, options?: unknown): void;
  _handleViewUpdate?(): void;
  _getVisiblePageIndex?(): number;
}

export interface OutlineInternalReader extends ZoteroInternalReader {
  _primaryView?: OutlinePrimaryView | null;
  _primarySDTView?: OutlineSdtView | null;
  toggleSidebar?(open: boolean): void;
}

export interface OutlineReader extends ZoteroReader {
  _type?: string;
  _internalReader?: OutlineInternalReader | null;
}

export interface Geometry {
  viewMode: ViewMode;
  /** 当前可见阅读滚动区域（PDF 查看器容器或 SDT 阅读帧）。 */
  view: Box;
  /** 阅读器视图宿主左边缘与宽度。 */
  hostLeft: number;
  hostWidth: number;
  /** 活动视图文档相对主窗口的偏移量。 */
  ox: number;
  oy: number;
  app: OutlinePdfApp | null;
  pv: OutlinePrimaryView | null;
  sdt: OutlineSdtView | null;
}

/** sidebar: 挂载于 Zotero 原生左侧边栏；docked: 左侧停靠回退模式；none: 隐藏。 */
export type Mode = "sidebar" | "docked" | "none";
