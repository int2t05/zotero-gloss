import { resolveAnchor, type AnchorRegion } from "../outline";
import { flattenOutline, type OutlineAnchor, type PaperOutline } from "../outline-schema";
import { getSdtView } from "../../platform/reader-utils";
import { makeSvgEl } from "./outline-svg";
import { cutHoles } from "./dom-helpers";
import { rectSig } from "./geometry-helpers";
import type { ReaderViewAdapter } from "./reader-view";
import type { Box, Guide, MarkItem, Mode, OutlineReader, OutlineSdtView } from "./types";

let nextOverlaySeq = 0;

export interface MarksSummary {
  found: number;
  total: number;
  /** 尚未轮到定位的锚点数。 */
  pending: number;
  exact: number;
  ambiguous: number;
  fallback: number;
}

export interface OverlayCallbacks {
  getMode(): Mode;
}

interface MarksLayer {
  key: string;
  summary: MarksSummary;
  items: MarkItem[];
  /** 节点 ID → 各锚点（按序）的定位状态。 */
  statuses: Map<string, string[]>;
  svg: SVGSVGElement;
  holes: SVGElement;
  raf: number;
  sig: string;
}

export class OutlineOverlay {
  readonly guideSvg: SVGSVGElement;
  private win: Window;
  private doc: Document;
  private root: HTMLElement;
  private view: ReaderViewAdapter;
  private callbacks: OverlayCallbacks;
  private idPrefix: string;
  private guide: Guide | null = null;
  private marks: MarksLayer | null = null;
  private popupBoxes: Box[] = [];
  private popupSig = "";
  private holeSig = "";

  constructor(
    win: Window,
    doc: Document,
    root: HTMLElement,
    view: ReaderViewAdapter,
    callbacks: OverlayCallbacks,
  ) {
    this.win = win;
    this.doc = doc;
    this.root = root;
    this.view = view;
    this.callbacks = callbacks;
    this.idPrefix = `glo-ov-${++nextOverlaySeq}`;
    this.guideSvg = makeSvgEl(doc, "svg", { class: "glo-guide" }) as SVGSVGElement;
  }

  get activeGuide(): Guide | null {
    return this.guide;
  }

  get marksKey(): string | null {
    return this.marks?.key ?? null;
  }

  get marksSummary(): MarksSummary | null {
    return this.marks?.summary ?? null;
  }

  get marksStatuses(): ReadonlyMap<string, readonly string[]> {
    return this.marks?.statuses ?? new Map();
  }

  get marksItems(): MarkItem[] {
    return this.marks?.items ?? [];
  }

  /**
   * 检测阅读器弹窗矩形变化并在需要挖洞的覆盖层元素上同步 clip-path。
   */
  updatePopups(
    reader: OutlineReader | null,
    readerDoc: Document | null,
    mode: Mode,
    holeEls: HTMLElement[],
  ): void {
    const boxes: Box[] = [];
    try {
      const frame = reader?._iframe;
      if (readerDoc && frame && mode !== "none") {
        const R = frame.getBoundingClientRect();
        for (const p of Array.from(
          readerDoc.querySelectorAll(".view-popup, .dialog-popup-overlay, .appearance-popup"),
        )) {
          const r = p.getBoundingClientRect();
          if (r.width < 4 || r.height < 4) continue;
          boxes.push({
            left: R.left + r.left,
            top: R.top + r.top,
            right: R.left + r.right,
            bottom: R.top + r.bottom,
          });
        }
      }
    } catch {
      // reader closing
    }
    const sig = boxes
      .map(
        (b) =>
          `${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.right)},${Math.round(b.bottom)}`,
      )
      .join(";");
    const elSig = holeEls
      .map((el) => (el.hidden ? "-" : rectSig(el.getBoundingClientRect())))
      .join(";");
    if (sig === this.popupSig && elSig === this.holeSig) return;
    this.popupSig = sig;
    this.holeSig = elSig;
    this.popupBoxes = boxes;
    if (this.marks) this.fillHoles(this.marks.holes);
    for (const el of holeEls) cutHoles(el, el.hidden ? [] : boxes);
  }

  /** 取消当前跳转提示并清空 SVG。 */
  cancelGuide(): void {
    if (!this.guide) return;
    const old = this.guide;
    this.guide = null;
    this.win.cancelAnimationFrame(old.raf);
    this.guideSvg.textContent = "";
  }

  /** 移除“显示全部重点”图层，并取消未完成的定位。 */
  removeMarks(): void {
    if (!this.marks) return;
    const old = this.marks;
    this.marks = null;
    this.win.cancelAnimationFrame(old.raf);
    old.svg.remove();
  }

  /**
   * 立即建立重点图层并逐条定位，定位到一条即绘制一条（跳过重复绘制，但保留每个锚点的反查关联）。
   * 每条锚点处理完都会回调 `onProgress`，进度见 `marksSummary` 与 `marksStatuses`。
   */
  async buildMarks(
    key: string,
    reader: OutlineReader,
    o: PaperOutline,
    onProgress: () => void,
  ): Promise<void> {
    const doc = this.doc;
    const svg = makeSvgEl(doc, "svg", { class: "glo-marks" }) as SVGSVGElement;
    const { group, clip, holes } = this.createLayer(svg, "marks");
    const nodes = flattenOutline(o).map((f) => f.node);
    const total = nodes.reduce((sum, node) => sum + node.anchors.length, 0);
    const summary = { found: 0, total, pending: total, exact: 0, ambiguous: 0, fallback: 0 };

    // 插入在 guideSvg 下方，确保新触发的跳转引导始终置顶。
    this.root.insertBefore(svg, this.guideSvg);
    const statuses = new Map<string, string[]>();
    const marksLayer: MarksLayer = {
      key,
      summary,
      items: [],
      statuses,
      svg,
      holes,
      raf: 0,
      sig: "",
    };
    this.marks = marksLayer;

    const frame = () => {
      const m = this.marks;
      if (m !== marksLayer) return;
      m.raf = this.win.requestAnimationFrame(frame);
      const sig = this.view.viewSignature(reader, this.popupSig);
      if (sig === m.sig) return;
      m.sig = sig;
      const g = this.view.geometry(reader);
      svg.style.display = g && this.callbacks.getMode() !== "none" ? "" : "none";
      if (!g) return;
      this.clipView(clip, holes, g.view);
      const painted = new Set<string>();
      for (const it of m.items) {
        const resolved = this.view.resolveOverlayBoxes(reader, g, it.region);
        const b = resolved.box;
        const near = !!b && b.bottom > g.view.top - 400 && b.top < g.view.bottom + 400;
        it.focus = near ? resolved.focus : [];
        this.drawLines(it.group, it.lines, it.focus, "glo-mark-line", painted);
      }
    };
    marksLayer.raf = this.win.requestAnimationFrame(frame);

    for (const node of nodes) {
      const nodeStatuses: string[] = [];
      statuses.set(node.id, nodeStatuses);
      for (const [index, a] of node.anchors.entries()) {
        let region: AnchorRegion | null = null;
        try {
          region = await this.locateMark(marksLayer, reader, a, (status) => {
            nodeStatuses[index] = status;
          });
        } catch (e) {
          Zotero.debug(`[Gloss] outline mark: ${e}`);
        }
        // 图层被移除或替换即代表本次定位已取消
        if (this.marks !== marksLayer) return;
        if (region) {
          const item = makeSvgEl(doc, "g", { class: "glo-mark-item" });
          group.append(item);
          marksLayer.items.push({ region, nodeId: node.id, focus: [], group: item, lines: [] });
          marksLayer.sig = ""; // 视图未动也要在下一帧补画新条目
          summary.found++;
        }
        summary.pending--;
        try {
          onProgress();
        } catch (e) {
          // 侧栏文档可能已销毁，重建后由调用方按图层补回
          Zotero.debug(`[Gloss] outline marks progress: ${e}`);
        }
      }
    }
  }

  /** 定位单条锚点并计入图层统计；返回可绘制的区域，无法定位或图层已取消时返回 null。 */
  private async locateMark(
    layer: MarksLayer,
    reader: OutlineReader,
    a: OutlineAnchor,
    describe: (status: string) => void,
  ): Promise<AnchorRegion | null> {
    const { summary } = layer;
    if (!a.quote && !a.figure) {
      describe("未定位，缺少引文或图号");
      return null;
    }
    // 同页锚点命中页面缓存时只走微任务，逐条让出事件循环才能绘制进度并响应点击
    await new Promise((resolve) => setTimeout(resolve, 0));
    const region = await resolveAnchor(reader, a);
    if (this.marks !== layer) return null;
    if (region?.ambiguous) {
      describe("未定位，同页有多处相同引文");
      summary.ambiguous++;
      return null;
    }
    const sdt = getSdtView(reader) as OutlineSdtView | null;
    const target = region && sdt ? this.view.resolveSdtTarget(reader, sdt, region) : null;
    if (target?.pageFallback) {
      describe("未定位，仅回退到来源页首");
      summary.fallback++;
      return null;
    }
    if (!region || (sdt ? !target : !region.box)) {
      describe("未定位，未匹配原文或页码");
      return null;
    }
    if (sdt ? target?.focusRange : region.focus.length) {
      describe("已定位");
      summary.exact++;
    } else {
      describe("近似定位，仅匹配到图表或段落");
    }
    return region;
  }

  private createLayer(svg: SVGSVGElement, name: "marks" | "guide") {
    const doc = this.doc;
    const clipId = `${this.idPrefix}-${name}-clip`;
    const maskId = `${this.idPrefix}-${name}-holes`;
    const clip = makeSvgEl(doc, "rect");
    const cp = makeSvgEl(doc, "clipPath", { id: clipId });
    cp.append(clip);
    const defs = makeSvgEl(doc, "defs");
    defs.append(cp);
    const holes = makeSvgEl(doc, "mask", { id: maskId, maskUnits: "userSpaceOnUse" });
    defs.append(holes);
    const layer = makeSvgEl(doc, "g", { "clip-path": `url(#${clipId})`, mask: `url(#${maskId})` });
    svg.append(defs, layer);

    return { group: layer, clip, holes };
  }

  private clipView(clip: SVGElement, holes: SVGElement, view: Box): void {
    clip.setAttribute("x", String(view.left));
    clip.setAttribute("y", String(view.top));
    clip.setAttribute("width", String(Math.max(0, view.right - view.left)));
    clip.setAttribute("height", String(Math.max(0, view.bottom - view.top)));
    this.fillHoles(holes);
  }

  /** 跳转时短暂加深重点句下划线，渐隐后停止跟踪视图。 */
  showGuide(reader: OutlineReader, region: AnchorRegion): void {
    this.cancelGuide();
    const { group, clip, holes } = this.createLayer(this.guideSvg, "guide");
    const lines: SVGElement[] = [];
    const guide: Guide = { raf: 0, box: null };
    this.guide = guide;
    const duration = 2000;
    const fade = 600;
    const start = this.win.performance.now();
    const frame = () => {
      if (this.guide !== guide) return;
      const elapsed = this.win.performance.now() - start;
      if (elapsed >= duration) {
        this.cancelGuide();
        return;
      }
      guide.raf = this.win.requestAnimationFrame(frame);
      const g = this.view.geometry(reader);
      if (!g) return;
      this.clipView(clip, holes, g.view);
      const resolved = this.view.resolveOverlayBoxes(reader, g, region);
      guide.box = resolved.box;
      group.style.opacity = String(Math.min(1, (duration - elapsed) / fade));
      this.drawLines(group, lines, resolved.focus, "glo-guide-mark");
    };
    guide.raf = this.win.requestAnimationFrame(frame);
  }

  private drawLines(
    group: SVGElement,
    lines: SVGElement[],
    focus: Box[],
    cls: string,
    painted?: Set<string>,
  ): void {
    focus.forEach((b, i) => {
      let line = lines[i];
      if (!line) {
        line = makeSvgEl(this.doc, "line", { class: cls });
        group.append(line);
        lines.push(line);
      }
      const key = [b.left, b.right, b.bottom].join(",");
      line.style.display = painted?.has(key) ? "none" : "";
      painted?.add(key);
      line.setAttribute("x1", String(b.left));
      line.setAttribute("x2", String(b.right));
      line.setAttribute("y1", String(b.bottom + 1.5));
      line.setAttribute("y2", String(b.bottom + 1.5));
    });
    for (const line of lines.slice(focus.length)) line.style.display = "none";
  }

  /** 在遮罩中挖去阅读器弹窗区域（白=绘制，黑=挖洞）。 */
  private fillHoles(mask: SVGElement): void {
    const sig = this.popupSig;
    if (mask.getAttribute("data-sig") === sig && mask.firstChild) return;
    mask.setAttribute("data-sig", sig);
    mask.textContent = "";
    mask.append(
      makeSvgEl(this.doc, "rect", {
        x: "-10000",
        y: "-10000",
        width: "30000",
        height: "30000",
        fill: "white",
      }),
    );
    for (const b of this.popupBoxes) {
      mask.append(
        makeSvgEl(this.doc, "rect", {
          x: String(b.left - 4),
          y: String(b.top - 4),
          width: String(b.right - b.left + 8),
          height: String(b.bottom - b.top + 8),
          rx: "8",
          fill: "black",
        }),
      );
    }
  }

  destroy(): void {
    this.removeMarks();
    this.cancelGuide();
  }
}
