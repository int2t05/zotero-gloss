/**
 * 文章脉络侧栏内部共享常量与类型定义。
 */
import type { AnchorRegion } from "../../outline";

/** 导航栏宽度上下限（px）。 */
export const MIN_W = 200;
export const MAX_W = 640;
/** 触发浮动模式前保留的最小 PDF 可视宽度（px）。 */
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
  app: any;
  pv: any;
  sdt: any;
}

/** sidebar: 挂载于 Zotero 原生左侧边栏；docked/floating: 兼容回退模式；none: 隐藏。 */
export type Mode = "sidebar" | "docked" | "floating" | "none";
