/**
 * Render PDF pages / regions to images via the reader's pdf.js (same approach
 * Zotero uses for image annotations), and helpers for vision-capable models.
 */
import type { ImageContent } from "@earendil-works/pi-ai";
import { getSettings } from "./config";
import { completeText, getModel, isCliModel, listModels } from "./llm";
import { getPdfApp, getPageLabel, getSdtView, getViewerWindow, waive } from "./reader-utils";
import type { SelectedRegion } from "./ui/region-select";

export interface RenderedRegion {
  data: string; // base64 (no data: prefix)
  mimeType: string;
  dataUrl: string;
  width: number;
  height: number;
  pageIndex: number;
  pageLabel: string;
  /** PDF user-space rect [x1, y1, x2, y2], empty if captured from Reading Mode without a single box */
  rect: number[];
  /** Page box [x1, y1, x2, y2] */
  pageView: number[];
  /** Captured directly from Zotero Reading Mode DOM rather than pdf.js */
  isSdtCapture?: boolean;
  selection?: import("./quick").Selection;
}

function norm(r: number[]): [number, number, number, number] {
  const x1 = r[0] ?? 0;
  const y1 = r[1] ?? 0;
  const x2 = r[2] ?? 0;
  const y2 = r[3] ?? 0;
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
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

export async function getPageView(reader: any, pageIndex: number): Promise<number[]> {
  const app = await getPdfApp(reader);
  const page = waive(await waive(app.pdfDocument).getPage(pageIndex + 1));
  return Array.from(page.view as number[]);
}

/** Render a page (or a rect of it) to PNG/JPEG. Longest side ≤ maxSide px. */
export async function renderRegion(
  reader: any,
  pageIndex: number,
  rect?: number[] | null,
  maxSide = 1600,
): Promise<RenderedRegion> {
  const Cu = Components.utils;
  const app = await getPdfApp(reader);
  const win = getViewerWindow(reader);
  if (!win) throw new Error("无法访问 PDF 视图窗口");
  const doc = waive(app.pdfDocument);
  if (pageIndex < 0 || pageIndex >= doc.numPages)
    throw new Error(`页码超出范围（共 ${doc.numPages} 页）`);
  const page = waive(await doc.getPage(pageIndex + 1));
  const view = Array.from(page.view as number[]);
  const rawRect = rect ? norm(rect) : norm(view);
  const viewRect = norm(view);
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

  const full = waive(page.getViewport(Cu.cloneInto({ scale }, win)));
  const vr = Array.from(full.convertToViewportRectangle(Cu.cloneInto(r, win)) as number[]);
  const [vx1, vy1, vx2, vy2] = norm(vr);
  const viewport = waive(
    page.getViewport(Cu.cloneInto({ scale, offsetX: -vx1, offsetY: -vy1 }, win)),
  );
  const width = Math.max(1, Math.round(vx2 - vx1));
  const height = Math.max(1, Math.round(vy2 - vy1));
  const canvas = waive(win.document.createElement("canvas"));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", Cu.cloneInto({ alpha: false }, win));
  ctx.skipBlender = true; // Zotero's pdf.js would otherwise apply the reader's (dark) theme
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  const renderContext = waive(Cu.cloneInto({}, win));
  renderContext.canvasContext = ctx;
  renderContext.viewport = viewport;
  await waive(page.render(renderContext)).promise;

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

/** Capture a dragged region directly from Zotero Reading Mode (SDTView) pixels. */
export async function captureSdtRegion(
  win: any,
  reader: any,
  sel: SelectedRegion,
  maxSide = 1600,
): Promise<RenderedRegion> {
  // Let the removed selection overlay repaint before capturing pixels
  await new Promise((r) => win.requestAnimationFrame(() => r(undefined)));
  const sdt = getSdtView(reader);
  if (!sdt || !sel.sdtBox) throw new Error("阅读模式视图不可用");
  const sdtWin = waive(sdt._iframeWindow);
  const sdtDoc = waive(sdt._iframeDocument) as Document | undefined;
  if (!sdtWin || !sdtDoc) throw new Error("无法访问阅读模式页面内容");
  const unwaivedSdtWin = Components.utils.unwaiveXrays(sdtWin);

  let bgColor = "#ffffff";
  try {
    for (const el of [sdtDoc.getElementById("sdt-content"), sdtDoc.body, sdtDoc.documentElement]) {
      if (!el) continue;
      const bg = sdtWin.getComputedStyle(el).backgroundColor;
      if (bg && bg !== "transparent" && !/rgba\(.*,\s*0\)$/.test(bg)) {
        bgColor = bg;
        break;
      }
    }
  } catch {
    // keep white fallback
  }

  const w = Math.max(1, sel.sdtBox.width);
  const h = Math.max(1, sel.sdtBox.height);
  const scale = Math.max(1, Math.min(2.5, maxSide / Math.max(w, h)));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const canvas = win.document.createElement("canvas") as HTMLCanvasElement;
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d", { alpha: false }) as any;
  if (!ctx) throw new Error("无法创建截图画布");

  let captured = false;
  if (typeof ctx.drawWindow === "function") {
    try {
      ctx.save();
      ctx.scale(scale, scale);
      ctx.drawWindow(
        unwaivedSdtWin,
        (Number(sdtWin.scrollX) || 0) + sel.sdtBox.x,
        (Number(sdtWin.scrollY) || 0) + sel.sdtBox.y,
        w,
        h,
        bgColor,
      );
      ctx.restore();
      captured = true;
    } catch {
      // fall through to drawSnapshot
    }
  }
  if (!captured) {
    try {
      const global = win.browsingContext?.currentWindowGlobal;
      if (typeof global?.drawSnapshot === "function") {
        const snapRect = new win.DOMRect(
          sel.screen.left,
          sel.screen.top,
          sel.screen.right - sel.screen.left,
          sel.screen.bottom - sel.screen.top,
        );
        const bmp = await global.drawSnapshot(snapRect, scale, bgColor);
        if (bmp) {
          ctx.drawImage(bmp, 0, 0, cw, ch);
          bmp.close?.();
          captured = true;
        }
      }
    } catch {
      // handled below
    }
  }
  if (!captured) throw new Error("无法截取当前阅读模式画面");

  const mimeType = cw * ch > 1_200_000 ? "image/jpeg" : "image/png";
  const dataUrl: string = canvas.toDataURL(mimeType, 0.9);
  const pageView =
    sel.rect.length === 4 ? await getPageView(reader, sel.pageIndex).catch(() => []) : [];
  return {
    data: dataUrl.slice(dataUrl.indexOf(",") + 1),
    mimeType,
    dataUrl,
    width: cw,
    height: ch,
    pageIndex: sel.pageIndex,
    pageLabel: await getPageLabel(reader, sel.pageIndex),
    rect: sel.rect,
    pageView,
    isSdtCapture: true,
    ...(sel.selection !== undefined ? { selection: sel.selection } : {}),
  };
}

export function toImageContent(img: { data: string; mimeType: string }): ImageContent {
  return { type: "image", data: img.data, mimeType: img.mimeType };
}

export function modelSupportsImages(model: any): boolean {
  return Array.isArray(model?.input) && model.input.includes("image");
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
  const candidates = [
    preferred,
    s.quickModel,
    s.model,
    "deepseek-flash",
    ...listModels().map((m) => m.id),
  ].filter((id): id is string => isModelConfigured(id, s));
  for (const id of candidates) {
    if (modelSupportsImages(getModel(id))) return id;
  }
  // Antigravity CLI can read workspace image files from disk when no native vision model is enabled.
  return candidates.find((id) => id === "agy" || id.startsWith("agy:")) || null;
}

/** Ask a vision model about an image and return its text answer (for text-only sessions). */
export async function describeImage(
  img: { data: string; mimeType: string },
  question: string,
  signal?: AbortSignal,
): Promise<string> {
  const id = visionModelId();
  if (!id)
    throw new Error(
      "没有可用的视觉模型（需要 DeepSeek V4.1 Flash、Claude Code、Codex 或 Antigravity）",
    );
  return completeText(
    {
      systemPrompt:
        "You are a precise vision assistant for reading academic papers. Describe exactly what is visible (figures, axes, legends, trends, table cells, equations as LaTeX, text). Do not invent details that are not visible.",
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
