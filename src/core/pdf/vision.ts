/**
 * Render PDF pages / regions to images via the reader's pdf.js (same approach
 * Zotero uses for image annotations), and helpers for vision-capable models.
 */
import type { ImageContent } from "@earendil-works/pi-ai";
import { getSettings } from "../platform/config";
import { completeText, getModel, isCliModel, listModels } from "../runtime/llm";
import { getPdfApp, getPageLabel, getViewerWindow, waive } from "../platform/reader-utils";
import { normalizeRect } from "./text";

export interface RenderedRegion {
  data: string; // base64 (no data: prefix)
  mimeType: string;
  dataUrl: string;
  width: number;
  height: number;
  pageIndex: number;
  pageLabel: string;
  /** PDF user-space rect [x1, y1, x2, y2]. */
  rect: number[];
  /** Page box [x1, y1, x2, y2] */
  pageView: number[];
}

/** Convert a top-left-origin fractional region {x,y,w,h} (0–1) to a PDF rect. */
export function fractionToRect(
  view: number[],
  f: { x: number; y: number; w: number; h: number },
): number[] {
  const vx1 = view[0] ?? 0;
  const vy1 = view[1] ?? 0;
  const vx2 = view[2] ?? 0;
  const vy2 = view[3] ?? 0;
  const W = vx2 - vx1;
  const H = vy2 - vy1;
  const clamp01 = (v: number) => Math.max(0, Math.min(1, Number(v) || 0));
  const x = clamp01(f.x);
  const y = clamp01(f.y);
  const w = Math.max(0.02, Math.min(1 - x, clamp01(f.w) || 1));
  const h = Math.max(0.02, Math.min(1 - y, clamp01(f.h) || 1));
  const x1 = vx1 + x * W;
  const y2 = vy2 - y * H;
  return [x1, y2 - h * H, x1 + w * W, y2];
}

interface RenderViewport {
  width: number;
  height: number;
  transform?: number[];
  convertToViewportRectangle(rect: number[]): number[];
}

interface RenderPdfPage extends ZoteroPdfPage {
  getViewport(params: {
    scale: number;
    rotation?: number;
    offsetX?: number;
    offsetY?: number;
  }): RenderViewport;
  render(params: { canvasContext: CanvasRenderingContext2D; viewport: RenderViewport }): {
    promise: Promise<void>;
  };
}

interface RenderCanvasContext extends CanvasRenderingContext2D {
  skipBlender?: boolean;
}

export async function getPageView(reader: ZoteroReader, pageIndex: number): Promise<number[]> {
  const app = await getPdfApp(reader);
  const doc = waive<ZoteroPdfDocument | undefined>(app.pdfDocument);
  if (!doc) throw new Error("PDF 文档尚未加载完成");
  const page = waive<ZoteroPdfPage>(await doc.getPage(pageIndex + 1));
  return Array.from(page.view);
}

/** Render a page (or a rect of it) to PNG/JPEG. Longest side ≤ maxSide px. */
export async function renderRegion(
  reader: ZoteroReader,
  pageIndex: number,
  rect?: number[] | null,
  maxSide = 1600,
): Promise<RenderedRegion> {
  const Cu = Components.utils;
  const app = await getPdfApp(reader);
  const win = getViewerWindow(reader);
  if (!win) throw new Error("无法访问 PDF 视图窗口");
  const doc = waive<ZoteroPdfDocument | undefined>(app.pdfDocument);
  if (!doc) throw new Error("PDF 文档尚未加载完成");
  if (pageIndex < 0 || pageIndex >= doc.numPages)
    throw new Error(`页码超出范围（共 ${doc.numPages} 页）`);
  const page = waive(await doc.getPage(pageIndex + 1)) as RenderPdfPage;
  const view = Array.from(page.view);
  const rawRect = rect ? normalizeRect(rect) : normalizeRect(view);
  const viewRect = normalizeRect(view);
  const r: [number, number, number, number] = [
    Math.max(rawRect[0], viewRect[0]),
    Math.max(rawRect[1], viewRect[1]),
    Math.min(rawRect[2], viewRect[2]),
    Math.min(rawRect[3], viewRect[3]),
  ];
  const wPt = r[2] - r[0];
  const hPt = r[3] - r[1];
  if (wPt < 2 || hPt < 2) throw new Error("区域太小");
  const scale = Math.max(1, Math.min(4, maxSide / Math.max(wPt, hPt)));

  const full = waive<RenderViewport>(page.getViewport(Cu.cloneInto({ scale }, win)));
  const vr = Array.from(full.convertToViewportRectangle(Cu.cloneInto(r, win)));
  const [vx1, vy1, vx2, vy2] = normalizeRect(vr);
  const viewport = waive<RenderViewport>(
    page.getViewport(Cu.cloneInto({ scale, offsetX: -vx1, offsetY: -vy1 }, win)),
  );
  const width = Math.max(1, Math.round(vx2 - vx1));
  const height = Math.max(1, Math.round(vy2 - vy1));
  const canvas = waive<HTMLCanvasElement>(win.document.createElement("canvas"));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext(
    "2d",
    Cu.cloneInto({ alpha: false }, win),
  ) as RenderCanvasContext | null;
  if (!ctx) throw new Error("无法创建 PDF 渲染画布");
  ctx.skipBlender = true; // Zotero's pdf.js would otherwise apply the reader's (dark) theme
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  const renderContext = waive(Cu.cloneInto({}, win)) as {
    canvasContext: CanvasRenderingContext2D;
    viewport: RenderViewport;
  };
  renderContext.canvasContext = ctx;
  renderContext.viewport = viewport;
  await waive<{ promise: Promise<void> }>(page.render(renderContext)).promise;

  const mimeType = width * height > 1_200_000 ? "image/jpeg" : "image/png";
  const dataUrl: string = canvas.toDataURL(mimeType, 0.9);
  return {
    data: dataUrl.slice(dataUrl.indexOf(",") + 1),
    mimeType,
    dataUrl,
    width,
    height,
    pageIndex,
    pageLabel: await getPageLabel(reader, pageIndex),
    rect: r.map((v) => Math.round(v * 1000) / 1000),
    pageView: view,
  };
}

export function toImageContent(img: { data: string; mimeType: string }): ImageContent {
  return { type: "image", data: img.data, mimeType: img.mimeType };
}

export function modelSupportsImages(model: unknown): boolean {
  if (!model || typeof model !== "object" || !("input" in model)) return false;
  const input = (model as { input?: unknown }).input;
  return Array.isArray(input) && input.includes("image");
}

function isModelConfigured(
  id: string | undefined,
  s: ReturnType<typeof getSettings>,
): id is string {
  if (!id) return false;
  if (isCliModel(id)) {
    const provider = id.split(":")[0];
    return (
      (provider === "claude-code" && s.cliClaudeEnabled) ||
      (provider === "codex" && s.cliCodexEnabled) ||
      (provider === "agy" && s.cliAgyEnabled)
    );
  }
  return !!s.apiKey.trim();
}

/** A configured model that accepts image input (prefers the quick model, falls back to agy disk images). */
export function visionModelId(preferred?: string): string | null {
  const s = getSettings();
  const candidates = [preferred, s.quickModel, s.model, ...listModels().map((m) => m.id)].filter(
    (id): id is string => isModelConfigured(id, s),
  );
  for (const id of candidates) {
    if (modelSupportsImages(getModel(id))) return id;
  }
  // Antigravity CLI can read workspace image files from disk when no native vision model is enabled.
  return candidates.find((id) => id === "agy" || id.startsWith("agy:")) || null;
}

/** System prompt for describing paper images (shared by production calls and prompt fixtures). */
export const VISION_SYSTEM_PROMPT =
  "You are a precise vision assistant for reading academic papers. Describe exactly what is visible (figures, axes, legends, trends, table cells, equations as LaTeX, text). Do not invent details that are not visible.";

export const NO_VISION_MODEL_ERROR = "当前没有支持图片的模型，请配置视觉模型或启用支持图片的 CLI";

/** Ask a vision model about an image and return its text answer (for text-only sessions). */
export async function describeImage(
  img: { data: string; mimeType: string },
  question: string,
  signal?: AbortSignal,
): Promise<string> {
  const id = visionModelId();
  if (!id) throw new Error(NO_VISION_MODEL_ERROR);
  return completeText(
    {
      systemPrompt: VISION_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: question || "Describe this image from a paper in detail." },
            toImageContent(img),
          ],
          timestamp: Date.now(),
        },
      ],
    },
    { model: id, ...(signal ? { signal } : {}) },
  );
}
