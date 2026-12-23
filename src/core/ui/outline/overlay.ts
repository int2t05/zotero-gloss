/**
 * 文章脉络 SVG 叠加层模块（OutlineOverlay）。
 * 负责跳转引导线层、全部重点 marks 层、唯一 SVG clip/mask ID、弹窗挖洞遮罩
 * 以及焦点矩形/下划线元素池的复用与统一 rAF 调度。
 */
import { resolveAnchor, type AnchorRegion } from "../../outline";
import { flattenOutline, type PaperOutline } from "../../outline-schema";
import { getSdtView } from "../../reader-utils";
import { guideConnectorPath, makeSvgEl } from "../outline-svg";
import { cutHoles } from "./dom-helpers";
import { rectSig } from "./geometry-helpers";
import type { ReaderViewAdapter } from "./reader-view";
import type { Box, Guide, MarkItem, Mode } from "./types";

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
  getCurrentReader(): any;
  onGuideCancelled(guide: Guide): void;
  onMarksRemoved(items: MarkItem[]): void;
  onActiveTargetMoved(target: Guide | MarkItem[]): void;
}

interface MarksLayer {
  key: string;
  items: MarkItem[];
  svg: SVGSVGElement;
  clip: SVGElement;
  raf: number;
  sig: string;
}

export class OutlineOverlay {
  readonly guideSvg: SVGSVGElement;
  private win: any;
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
    win: any,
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
  updatePopups(reader: any, readerDoc: Document | null, mode: Mode, holeEls: HTMLElement[]): void {
    const boxes: Box[] = [];
    try {
      const frame = reader?._iframe as Element | undefined;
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

  /** 取消当前跳转引导线并清空 SVG。 */
  cancelGuide(): void {
    if (!this.guide) return;
    const old = this.guide;
    this.guide = null;
    this.win.cancelAnimationFrame(old.raf);
    this.guideSvg.textContent = "";
    this.callbacks.onGuideCancelled(old);
  }

  /** 移除“显示全部重点”图层。 */
  removeMarks(): void {
    this.marksToken++;
    if (!this.marks) return;
    const old = this.marks;
    this.marks = null;
    this.win.cancelAnimationFrame(old.raf);
    old.svg.remove();
    this.callbacks.onMarksRemoved(old.items);
  }

  /**
   * 异步解析并绘制当前脉络的全部重点图层（跳过重复绘制，但保留每个锚点的反查关联）。
   */
  async buildMarks(
    key: string,
    reader: any,
    o: PaperOutline,
    getNodeColor: (id: string) => string,
    getChipEls: (nodeId: string) => NodeListOf<Element> | undefined,
    onSummary: (summary: MarksSummary) => void,
  ): Promise<void> {
    const token = ++this.marksToken;
    const found: { region: AnchorRegion; color: string; nodeId: string }[] = [];
    let total = 0;
    let exact = 0;
    let ambiguous = 0;
    let fallback = 0;
    const sdt = getSdtView(reader);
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
        found.push({ region, color: getNodeColor(f.node.id), nodeId: f.node.id });
      }
    }
    if (token !== this.marksToken) return;
    onSummary({ found: found.length, total, exact, ambiguous, fallback });

    const doc = this.doc;
    const svg = makeSvgEl(doc, "svg", { class: "glo-marks" }) as SVGSVGElement;
    const clipId = `${this.idPrefix}-marks-clip`;
    const maskId = `${this.idPrefix}-marks-holes`;
    const clip = makeSvgEl(doc, "rect");
    const cp = makeSvgEl(doc, "clipPath", { id: clipId });
    cp.append(clip);
    const defs = makeSvgEl(doc, "defs");
    defs.append(cp);
    const holes = makeSvgEl(doc, "mask", { id: maskId, maskUnits: "userSpaceOnUse" });
    defs.append(holes);
    const layer = makeSvgEl(doc, "g", { "clip-path": `url(#${clipId})`, mask: `url(#${maskId})` });
    svg.append(defs, layer);

    const items: MarkItem[] = found.map((f) => {
      const g = makeSvgEl(doc, "g", { class: "glo-mark-item" });
      g.style.setProperty("--glo-guide", f.color);
      const box = makeSvgEl(doc, "rect", { class: "glo-mark-block", rx: "4", ry: "4" });
      const focus = f.region.focus.map(() =>
        makeSvgEl(doc, "rect", { class: "glo-mark-focus", rx: "2", ry: "2" }),
      );
      const lines = f.region.focus.map(() => makeSvgEl(doc, "line", { class: "glo-mark-line" }));
      g.append(box, ...focus, ...lines);
      layer.append(g);
      return { ...f, box: null, focus: [], els: { box, focus, lines } };
    });

    // 插入在 guideSvg 下方，确保新触发的跳转引导始终置顶。
    this.root.insertBefore(svg, this.guideSvg);
    const marksLayer: MarksLayer = { key, items, svg, clip, raf: 0, sig: "" };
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
      clip.setAttribute("x", String(g.view.left));
      clip.setAttribute("y", String(g.view.top));
      clip.setAttribute("width", String(Math.max(0, g.view.right - g.view.left)));
      clip.setAttribute("height", String(Math.max(0, g.view.bottom - g.view.top)));
      this.fillHoles(holes);
      const painted = new Set<string>();
      for (const it of m.items) {
        const resolved = this.view.resolveOverlayBoxes(reader, g, it.region);
        const b = resolved.box;
        const near = !!b && b.bottom > g.view.top - 400 && b.top < g.view.bottom + 400;
        const parentGroup = it.els.box.parentNode as SVGElement;
        parentGroup.style.display = near ? "" : "none";
        it.box = near ? b : null;
        it.focus = [];
        if (!near || !b) continue;
        const signature = [b.left, b.top, b.right, b.bottom].join(",");
        it.els.box.style.display = painted.has(signature) ? "none" : "";
        painted.add(signature);
        const pad = 3;
        it.els.box.setAttribute("x", String(b.left - pad));
        it.els.box.setAttribute("y", String(b.top - pad));
        it.els.box.setAttribute("width", String(b.right - b.left + pad * 2));
        it.els.box.setAttribute("height", String(b.bottom - b.top + pad * 2));

        this.ensureFocusPool(
          parentGroup,
          it.els.focus,
          it.els.lines,
          resolved.focus.length,
          "glo-mark-focus",
          "glo-mark-line",
        );
        resolved.focus.forEach((fb, i) => {
          it.focus.push(fb);
          const f = it.els.focus[i];
          const l = it.els.lines[i];
          if (!f || !l) return;
          const lineKey = ["line", fb.left, fb.top, fb.right, fb.bottom].join(",");
          const duplicate = painted.has(lineKey);
          painted.add(lineKey);
          f.style.display = duplicate ? "none" : "";
          f.setAttribute("x", String(fb.left - 1.5));
          f.setAttribute("y", String(fb.top - 1));
          f.setAttribute("width", String(fb.right - fb.left + 3));
          f.setAttribute("height", String(fb.bottom - fb.top + 2));
          l.style.display = duplicate ? "none" : "";
          l.setAttribute("x1", String(fb.left));
          l.setAttribute("x2", String(fb.right));
          l.setAttribute("y1", String(fb.bottom + 1.5));
          l.setAttribute("y2", String(fb.bottom + 1.5));
        });
        this.hideUnusedFocusPool(it.els.focus, it.els.lines, resolved.focus.length);
      }
      this.callbacks.onActiveTargetMoved(m.items);
    };
    marksLayer.raf = this.win.requestAnimationFrame(frame);
  }

  /** 绘制跳转目标的高亮框、关键句下划线与渐隐贝塞尔引导线。 */
  showGuide(
    reader: any,
    region: AnchorRegion,
    from: HTMLElement,
    gutterFrameOffset: () => { x: number; y: number },
    color: string,
  ): void {
    this.cancelGuide();
    const doc = this.doc;
    const svg = this.guideSvg;
    svg.textContent = "";
    const clipId = `${this.idPrefix}-guide-clip`;
    const maskId = `${this.idPrefix}-guide-holes`;
    const defs = makeSvgEl(doc, "defs");
    const clip = makeSvgEl(doc, "clipPath", { id: clipId });
    const clipRect = makeSvgEl(doc, "rect");
    clip.append(clipRect);
    defs.append(clip);
    const holes = makeSvgEl(doc, "mask", { id: maskId, maskUnits: "userSpaceOnUse" });
    defs.append(holes);
    const group = makeSvgEl(doc, "g", { "clip-path": `url(#${clipId})`, mask: `url(#${maskId})` });
    group.style.setProperty("--glo-guide", color);
    const box = makeSvgEl(doc, "rect", { class: "glo-guide-box", rx: "6", ry: "6" });
    const focus = region.focus.map(() =>
      makeSvgEl(doc, "rect", { class: "glo-guide-focus", rx: "2", ry: "2" }),
    );
    const marks = region.focus.map(() => makeSvgEl(doc, "line", { class: "glo-guide-mark" }));
    const path = makeSvgEl(doc, "path", { class: "glo-guide-line" });
    const dot = makeSvgEl(doc, "circle", { class: "glo-guide-dot", r: "3" });
    const start = makeSvgEl(doc, "circle", { class: "glo-guide-start", r: "2.5" });
    group.append(box, ...focus, ...marks, path, dot, start);
    svg.append(defs, group);

    const LINE_HOLD = 2600;
    const FADE = 800;
    const guide: Guide = {
      nodeId: from.closest(".glo-node")?.getAttribute("data-id") || "",
      region,
      color,
      raf: 0,
      box: null,
      focus: [],
      ox: 0,
      oy: 0,
    };
    this.guide = guide;
    const t0 = this.win.performance.now();
    let sig = "";
    let lineGone = false;

    const frame = () => {
      if (this.guide !== guide) return;
      guide.raf = this.win.requestAnimationFrame(frame);
      const t = this.win.performance.now() - t0;
      const animating = t < LINE_HOLD + FADE + 50;
      if (!animating) {
        const next = this.view.viewSignature(reader, this.popupSig);
        if (next === sig && lineGone) return;
        sig = next;
      }
      const g = this.view.geometry(reader);
      const resolved = g ? this.view.resolveOverlayBoxes(reader, g, region) : null;
      const target = resolved?.box || null;
      if (!g || !resolved || !target) return;
      guide.ox = g.ox;
      guide.oy = g.oy;
      this.fillHoles(holes);
      clipRect.setAttribute("x", String(g.hostLeft));
      clipRect.setAttribute("y", String(g.view.top));
      clipRect.setAttribute("width", String(Math.max(0, g.view.right - g.hostLeft)));
      clipRect.setAttribute("height", String(Math.max(0, g.view.bottom - g.view.top)));

      const appear = String(Math.min(1, t / 220));
      const pad = resolved.exact ? 5 : 0;
      const bx = target.left - pad;
      const by = target.top - pad;
      const bw = target.right - target.left + pad * 2;
      const bh = resolved.exact
        ? target.bottom - target.top + pad * 2
        : Math.min(60, target.bottom - target.top);
      box.setAttribute("x", String(bx));
      box.setAttribute("y", String(by));
      box.setAttribute("width", String(bw));
      box.setAttribute("height", String(bh));
      box.style.opacity = appear;
      guide.box = { left: bx, top: by, right: bx + bw, bottom: by + bh };
      guide.focus = [];

      this.ensureFocusPool(
        group,
        focus,
        marks,
        resolved.focus.length,
        "glo-guide-focus",
        "glo-guide-mark",
        path,
      );
      resolved.focus.forEach((fb, i) => {
        const f = focus[i];
        const m = marks[i];
        if (!f || !m) return;
        guide.focus.push(fb);
        f.style.display = "";
        f.setAttribute("x", String(fb.left - 2));
        f.setAttribute("y", String(fb.top - 1.5));
        f.setAttribute("width", String(fb.right - fb.left + 4));
        f.setAttribute("height", String(fb.bottom - fb.top + 3));
        f.style.opacity = appear;
        m.style.display = "";
        m.setAttribute("x1", String(fb.left - 1));
        m.setAttribute("x2", String(fb.right + 1));
        m.setAttribute("y1", String(fb.bottom + 2));
        m.setAttribute("y2", String(fb.bottom + 2));
        m.style.opacity = appear;
      });
      this.hideUnusedFocusPool(focus, marks, resolved.focus.length);
      this.callbacks.onActiveTargetMoved(guide);

      if (lineGone) return;
      const lo = t < 220 ? t / 220 : t < LINE_HOLD ? 1 : Math.max(0, 1 - (t - LINE_HOLD) / FADE);
      if (lo <= 0) {
        lineGone = true;
        path.remove();
        dot.remove();
        start.remove();
        return;
      }
      const rawFr = from.getBoundingClientRect();
      const off = gutterFrameOffset();
      const fr = {
        left: rawFr.left + off.x,
        top: rawFr.top + off.y,
        right: rawFr.right + off.x,
        bottom: rawFr.bottom + off.y,
        height: rawFr.height,
      };
      const { sx, sy, ex, ey, d } = guideConnectorPath(fr, { x: bx, y: by, w: bw, h: bh }, g.view);
      path.setAttribute("d", d);
      const draw = Math.min(1, t / 420);
      if (draw < 1) {
        const len = (path as SVGGeometryElement).getTotalLength?.() || Math.hypot(ex - sx, ey - sy);
        path.setAttribute("stroke-dasharray", `${len} ${len}`);
        path.setAttribute("stroke-dashoffset", String(len * (1 - draw)));
      } else if (path.hasAttribute("stroke-dasharray")) {
        path.removeAttribute("stroke-dasharray");
        path.removeAttribute("stroke-dashoffset");
      }
      path.style.opacity = String(lo);
      start.setAttribute("cx", String(sx));
      start.setAttribute("cy", String(sy));
      start.style.opacity = String(lo);
      dot.setAttribute("cx", String(ex));
      dot.setAttribute("cy", String(ey));
      dot.style.opacity = draw >= 1 ? String(lo) : "0";
    };
    guide.raf = this.win.requestAnimationFrame(frame);
  }

  /** 按需扩容焦点矩形与下划线 SVG 元素池，避免每帧重建 DOM。 */
  private ensureFocusPool(
    container: SVGElement,
    focus: SVGElement[],
    lines: SVGElement[],
    needed: number,
    focusClass: string,
    lineClass: string,
    before?: SVGElement,
  ): void {
    while (focus.length < needed) {
      const rf = makeSvgEl(this.doc, "rect", { class: focusClass, rx: "2", ry: "2" });
      const ln = makeSvgEl(this.doc, "line", { class: lineClass });
      focus.push(rf);
      lines.push(ln);
      if (before) {
        container.insertBefore(rf, before);
        container.insertBefore(ln, before);
      } else {
        container.append(rf, ln);
      }
    }
  }

  private hideUnusedFocusPool(focus: SVGElement[], lines: SVGElement[], used: number): void {
    for (let i = used; i < focus.length; i++) {
      const f = focus[i];
      const l = lines[i];
      if (f) f.style.display = "none";
      if (l) l.style.display = "none";
    }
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
