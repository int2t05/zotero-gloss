import { resolveAnchor, type AnchorRegion } from "../outline";
import { flattenOutline, type PaperOutline } from "../outline-schema";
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
  exact: number;
  ambiguous: number;
  fallback: number;
}

export interface OverlayCallbacks {
  getMode(): Mode;
  getCurrentReader(): OutlineReader | null;
}

interface MarksLayer {
  key: string;
  items: MarkItem[];
  svg: SVGSVGElement;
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
  private marksToken = 0;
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

  /** 移除“显示全部重点”图层。 */
  removeMarks(): void {
    this.marksToken++;
    if (!this.marks) return;
    const old = this.marks;
    this.marks = null;
    this.win.cancelAnimationFrame(old.raf);
    old.svg.remove();
  }

  /**
   * 异步解析并绘制当前脉络的全部重点图层（跳过重复绘制，但保留每个锚点的反查关联）。
   */
  async buildMarks(
    key: string,
    reader: OutlineReader,
    o: PaperOutline,
    getChipEls: (nodeId: string) => NodeListOf<Element> | undefined,
    onSummary: (summary: MarksSummary) => void,
  ): Promise<void> {
    const token = ++this.marksToken;
    const found: { region: AnchorRegion; nodeId: string }[] = [];
    let total = 0;
    let exact = 0;
    let ambiguous = 0;
    let fallback = 0;
    const sdt = getSdtView(reader) as OutlineSdtView | null;
    for (const f of flattenOutline(o)) {
      const chips = getChipEls(f.node.id);
      for (const [index, a] of f.node.anchors.entries()) {
        total++;
        const describe = (status: string) =>
          chips?.[index]?.setAttribute(
            "title",
            [status, a.quote || a.caption, `第 ${a.page} 页`].filter(Boolean).join(" · "),
          );
        describe("未定位，缺少引文或图号");
        if (!a.quote && !a.figure) continue;
        const region = await resolveAnchor(reader, a);
        if (token !== this.marksToken || reader !== this.callbacks.getCurrentReader()) return;
        if (!region) {
          describe("未定位，未匹配原文或页码");
          continue;
        }
        if (region.ambiguous) {
          ambiguous++;
          describe("未定位，同页有多处相同引文");
          continue;
        }
        const target = sdt ? this.view.resolveSdtTarget(reader, sdt, region) : null;
        if (sdt ? !target || target.pageFallback : !region.box) {
          if (sdt && target?.pageFallback) {
            fallback++;
            describe("未定位，仅回退到来源页首");
          } else {
            describe("未定位，未匹配原文或页码");
          }
          continue;
        }
        if (sdt ? target?.focusRange : region.focus.length) {
          exact++;
          describe("已定位");
        } else {
          describe("近似定位，仅匹配到图表或段落");
        }
        found.push({ region, nodeId: f.node.id });
      }
    }
    if (token !== this.marksToken) return;
    onSummary({ found: found.length, total, exact, ambiguous, fallback });

    const doc = this.doc;
    const svg = makeSvgEl(doc, "svg", { class: "glo-marks" }) as SVGSVGElement;
    const { group, clip, holes } = this.createLayer(svg, "marks");
    const items: MarkItem[] = found.map((f) => {
      const item = makeSvgEl(doc, "g", { class: "glo-mark-item" });
      group.append(item);
      return { ...f, focus: [], group: item, lines: [] };
    });

    // 插入在 guideSvg 下方，确保新触发的跳转引导始终置顶。
    this.root.insertBefore(svg, this.guideSvg);
    const marksLayer: MarksLayer = { key, items, svg, raf: 0, sig: "" };
    this.marks = marksLayer;

    const frame = () => {
      const m = this.marks;
      if (!m || m.svg !== svg) return;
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
