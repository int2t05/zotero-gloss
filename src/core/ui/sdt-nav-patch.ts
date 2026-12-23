/** 阅读模式原生大纲与 PDF 书签导航。每个视图独立维护点击和滚动状态。 */
import {
  matchReadingHeading,
  readingPageSpan,
  type ReadingHeading,
  findNearestSdtBlockForPoint,
  findSdtBlockForRect,
  getSdtBlockSourceInfo,
} from "../outline-sdt-geometry";
import { resolveFormulaFigure } from "./sdt-formulas";
import { revealReadingBlock } from "./sdt-reading";
import { getPdfApp, waive } from "../reader-utils";

/** 从 PDF destination 数组提取锚点坐标 `(x, y)` */
function pointFromPdfDest(dest: any[]): { x: number | null; y: number | null } | null {
  if (!Array.isArray(dest) || dest.length < 2) return null;
  const kind = String(dest[1]?.name || dest[1] || "");
  if (kind === "XYZ") {
    const x = typeof dest[2] === "number" ? dest[2] : null;
    const y = typeof dest[3] === "number" ? dest[3] : null;
    return y !== null ? { x, y } : null;
  }
  if (kind === "FitH" || kind === "FitBH") {
    const y = typeof dest[2] === "number" ? dest[2] : null;
    return y !== null ? { x: null, y } : null;
  }
  if (kind === "FitR" && typeof dest[2] === "number" && typeof dest[5] === "number") {
    return { x: dest[2], y: dest[5] };
  }
  return null;
}

/** 将大纲 location 对象序列化成稳定指纹，用于从 reader._state.outline 反查标题文字 */
function locationFingerprint(loc: any): string {
  if (!loc || typeof loc !== "object") return "";
  if (typeof loc.href === "string") return `href:${loc.href}`;
  if (typeof loc.dest === "string") return `dest:${loc.dest}`;
  if (Array.isArray(loc.dest)) {
    const ref = loc.dest[0];
    const refKey = typeof ref === "number" ? String(ref) : `${ref?.num ?? ""}_${ref?.gen ?? ""}`;
    return `destArr:${refKey}:${String(loc.dest[1]?.name || loc.dest[1] || "")}:${loc.dest[2] ?? ""}:${loc.dest[3] ?? ""}`;
  }
  if (loc.position && Number.isInteger(loc.position.pageIndex)) {
    const r = Array.isArray(loc.position.rects?.[0])
      ? loc.position.rects[0].map((v: any) => Math.round(Number(v) || 0)).join(",")
      : "";
    return `pos:${loc.position.pageIndex}:${r}`;
  }
  return "";
}

interface OutlineHint {
  title: string;
  depth?: number;
  after?: number;
  before?: number;
}

function outlineHint(reader: any, loc: any): OutlineHint | null {
  const ir = waive(reader._internalReader);
  const key = locationFingerprint(loc);
  const matches: OutlineHint[] = [];
  function visit(items: any, depth = 1): OutlineHint | null {
    if (!Array.isArray(items)) return null;
    const ref = (item: any) => {
      const path = /^#sdt-(\d+)/.exec(item?.location?.href);
      return path ? Number(path[1]) : undefined;
    };
    for (const [i, item] of items.entries()) {
      const title = item?.title?.trim();
      if (title) {
        const after = ref(items[i - 1]);
        const before = ref(items[i + 1]);
        const hint: OutlineHint = { title, depth };
        if (after !== undefined) hint.after = after;
        if (before !== undefined) hint.before = before;
        if (waive(item.location) === loc) return hint;
        if (key && locationFingerprint(item.location) === key) matches.push(hint);
      }
      const nested = visit(item?.items, depth + 1);
      if (nested) return nested;
    }
    return null;
  }
  const direct = visit(ir?._state?.outline);
  if (direct || matches.length)
    return direct || (matches.length === 1 ? (matches[0] ?? null) : null);
  return visit(ir?._baseViewOutline) || (matches.length === 1 ? (matches[0] ?? null) : null);
}

function headingIndex(doc: Document): ReadingHeading[] {
  const headings: ReadingHeading[] = [];
  for (const el of Array.from(doc.querySelectorAll("#sdt-content > [data-ref-path]"))) {
    const heading = /^H[1-6]$/i.test(el.tagName);
    if (!heading && !el.matches("p")) continue;
    const text = el.textContent?.replace(/\s+/g, " ").trim();
    if (text && text.length <= 260) {
      const entry: ReadingHeading = {
        index: Number(el.getAttribute("data-ref-path")),
        text,
        heading,
      };
      if (heading) entry.depth = Number(el.tagName[1]);
      headings.push(entry);
    }
  }
  return headings;
}

export class SdtOutlineNavPatch {
  private entries = new Map<any, () => void>();
  private restored = new WeakSet<object>();
  private repaired = new WeakSet<object>();

  sync(reader: any, primary: any): void {
    const ir = waive(reader?._internalReader);
    const secondary = waive(ir?._secondarySDTView);
    const views = [primary, secondary].filter((v) => v && !v._destroyed && v._iframe?.isConnected);
    for (const [view, release] of this.entries) {
      if (!views.includes(view)) {
        release();
        this.entries.delete(view);
      }
    }
    for (const view of views) {
      // PDF 异步返回的空书签会覆盖阅读模式大纲。仅在原生列表为空时恢复一次。
      if (
        ir?._lastView === view &&
        ir._state?.outline?.length === 0 &&
        !this.restored.has(view) &&
        view._structure?.catalog?.outline?.length &&
        view._iframeDocument?.getElementById("sdt-content")
      ) {
        this.restored.add(view);
        try {
          view._initOutline?.();
        } catch (e) {
          Zotero.debug("[Gloss] SDT outline: " + e);
        }
      }
      // 有些结构树把首字下沉的单个字母当成章名。只修正侧栏显示，原始引用仍由 Zotero 管理。
      const outline = ir?._state?.outline;
      if (
        ir?._lastView === view &&
        outline?.length &&
        !this.repaired.has(outline) &&
        view._options?.onSetOutline
      ) {
        this.repaired.add(outline);
        let changed = false;
        const fixed = Array.from(outline as any[], (item) => {
          const path = /^#sdt-(\d+)$/.exec(item.location?.href)?.[1];
          if (!path || !/^[A-Z]$/.test(item.title)) return item;
          const block = view._iframeDocument?.getElementById("sdt-" + path);
          const title = block?.previousElementSibling?.textContent?.trim();
          if (
            !title ||
            block.textContent.trim() !== item.title ||
            !/^[IVX]+\.\s+.{2,90}$/.test(title)
          )
            return item;
          changed = true;
          return { ...item, title };
        });
        if (changed) {
          try {
            view._options.onSetOutline(Components.utils.cloneInto(fixed, reader._iframeWindow));
          } catch (e) {
            Zotero.debug("[Gloss] SDT title: " + e);
          }
        }
      }
      if (!this.entries.has(view) && view._iframeDocument && view.navigate) {
        try {
          this.entries.set(view, this.bind(reader, view));
        } catch (e) {
          Zotero.debug("[Gloss] SDT navigation: " + e);
        }
      }
    }
  }

  private bind(reader: any, view: any): () => void {
    const original = view.navigate;
    const host = waive(reader._iframeWindow);
    const doc: Document = waive(view._iframeDocument);
    const win = Components.utils.unwaiveXrays(view._iframeWindow) as Window;
    const sidebar = Components.utils.unwaiveXrays(host) as Window;
    let pending: { title: string; key: string; time: number } | null = null;
    let headings: ReadingHeading[] | undefined;
    let revision = 0;
    let timers: ReturnType<typeof setTimeout>[] = [];
    const cancel = () => {
      revision++;
      timers.forEach((t) => {
        clearTimeout(t);
      });
      timers = [];
    };
    // Jasminum 只传 XYZ。同页条目可能完全重合，标题只对本次点击生效。
    const capture = (event: MouseEvent) => {
      pending = null;
      const el = event.target as Element;
      const row = el?.closest?.("#j-outline-viewer .tree-node[page][x][y]");
      if (!row || el.closest(".expander")) return;
      const title = row.querySelector(".node-title")?.textContent?.trim();
      const dest = [
        Number(row.getAttribute("page")) - 1,
        "XYZ",
        Number(row.getAttribute("x")),
        Number(row.getAttribute("y")),
      ];
      if (title) pending = { title, key: locationFingerprint({ dest }), time: Date.now() };
    };
    const clickMatchesLocation = (
      click: { key: string; time: number } | null,
      loc: any,
      page: number | null,
      dest?: any[],
    ) => {
      if (!click || Date.now() - click.time >= 2000) return false;
      if (click.key === locationFingerprint(loc)) return true;
      if (page === null || !Array.isArray(dest)) return false;
      const normalized = [page, dest[1], dest[2], dest[3]];
      return click.key === locationFingerprint({ dest: normalized });
    };

    const jump = (loc: any, options: any, hint: OutlineHint, page: number | null, dest?: any[]) => {
      const path = /^#sdt-(\d+(?:\.\d+)*)$/.exec(loc.href)?.[1];
      const ref = path ? Number(path.split(".")[0]) : undefined;
      const block = (id: string | number) =>
        doc.getElementById("sdt-" + id) ||
        doc.querySelector('#sdt-content [data-ref-path="' + id + '"]');
      let el: Element | null = path ? block(path) : null;
      const bounds =
        page === null
          ? null
          : readingPageSpan(view._structure?.catalog?.pages?.[page]?.contentRange);
      if (hint.title) {
        if (!headings?.length) headings = headingIndex(doc);
        const best = matchReadingHeading(hint.title, headings, bounds, ref, hint);
        if (best !== null && best !== ref) el = block(best) || el;
      }
      if (!el && ref !== undefined) el = block(ref);
      if (
        el &&
        /^[A-Z]$/.test(el.textContent?.trim() || "") &&
        el.previousElementSibling?.matches("p") &&
        /^[IVX]+\.\s+.{2,90}$/.test(el.previousElementSibling.textContent?.trim() || "")
      ) {
        el = el.previousElementSibling;
      }
      if (!el && page !== null) {
        const rect = loc.position?.rects?.[0];
        const point = dest ? pointFromPdfDest(dest) : rect && { x: rect[0], y: rect[3] };
        const id =
          (rect && findSdtBlockForRect(view._structure, page, rect)) ||
          (point && findNearestSdtBlockForPoint(view._structure, page, point));
        if (id) el = block(id);
      }
      if (!el?.isConnected) {
        const fallback =
          dest && page !== null ? Components.utils.cloneInto({ pageIndex: page }, host) : loc;
        return original.call(view, fallback, options);
      }
      // 当原生引用指向隐藏的合并公式时，定位到实际可见的 PDF 图。
      const targetEl = resolveFormulaFigure(el) || el;
      revealReadingBlock(targetEl);
      const top = () => Math.max(0, win.scrollY + targetEl.getBoundingClientRect().top - 28);
      // 借用原生 scrollCoords 保留历史记录，布局变化时只修正滚动位置。
      original.call(
        view,
        Components.utils.cloneInto({ scrollCoords: [win.scrollX, top()] }, host),
        options,
      );
      timers = [120, 360, 720].map((delay) =>
        setTimeout(() => {
          if (targetEl.isConnected && Math.abs(targetEl.getBoundingClientRect().top - 28) > 8)
            win.scrollTo(win.scrollX, top());
        }, delay),
      );
    };

    const navigate = (location: any, options?: any) => {
      cancel();
      const current = revision;
      const loc = waive(location);
      const click = pending;
      pending = null;
      try {
        if (
          loc &&
          !loc.annotationID &&
          (loc.dest || loc.position || loc.href?.startsWith("#sdt-") || !Object.keys(loc).length)
        ) {
          const hint = clickMatchesLocation(click, loc, null) ? click : outlineHint(reader, loc);
          if (!hint && !(click && Date.now() - click.time < 2000 && loc.dest))
            return original.call(view, location, options);
          if (loc.dest) {
            const resolve = async () => {
              const pdf = waive((await getPdfApp(reader)).pdfDocument);
              const dest =
                typeof loc.dest === "string" ? waive(await pdf.getDestination(loc.dest)) : loc.dest;
              const page =
                typeof dest?.[0] === "number" ? dest[0] : await pdf.getPageIndex(dest[0]);
              if (current !== revision) return;
              const resolvedHint =
                hint || (clickMatchesLocation(click, loc, page, dest) ? click : null);
              if (resolvedHint) jump(loc, options, resolvedHint, page, dest);
              else original.call(view, location, options);
            };
            if (Number.isInteger(loc.dest[0])) {
              const resolvedHint =
                hint || (clickMatchesLocation(click, loc, loc.dest[0], loc.dest) ? click : null);
              if (resolvedHint) return jump(loc, options, resolvedHint, loc.dest[0], loc.dest);
              return original.call(view, location, options);
            }
            void resolve().catch(() => {
              if (current === revision) original.call(view, location, options);
            });
            return;
          }
          if (!hint) return original.call(view, location, options);
          const info = loc.href && getSdtBlockSourceInfo(view._structure, loc.href.slice(5));
          return jump(loc, options, hint, info?.pageIndex ?? loc.position?.pageIndex ?? null);
        }
      } catch (e) {
        Zotero.debug("[Gloss] SDT fallback: " + e);
      }
      return original.call(view, location, options);
    };
    // Gecko 按原始 h2 / p 标签插入换行。只拼接已识别的首字，保留原生位置和复制格式。
    const getAnnotation = view.getAnnotationFromRange;
    const selection =
      getAnnotation &&
      Components.utils.exportFunction((range: Range, ...args: any[]) => {
        const annotation = waive(getAnnotation.call(view, range, ...args));
        if (annotation?.text && /^[A-Z]\s+[A-Z](?:\s|$)/.test(annotation.text)) {
          const start = waive(range).startContainer;
          const el = start.nodeType === 1 ? start : start.parentElement;
          if (el?.closest('[data-gloss="initial"]'))
            annotation.text = annotation.text.replace(/^([A-Z])\s+/, "$1");
        }
        return annotation;
      }, host);
    const wrapped = Components.utils.exportFunction(navigate, host);
    view.navigate = wrapped;
    if (selection) view.getAnnotationFromRange = selection;
    sidebar.addEventListener("click", capture, true);
    const events = ["pointerdown", "wheel", "keydown", "touchstart"];
    for (const type of events) win.addEventListener(type, cancel, true);
    return () => {
      cancel();
      try {
        sidebar.removeEventListener("click", capture, true);
        for (const type of events) win.removeEventListener(type, cancel, true);
        if (!view._destroyed && view.navigate === wrapped) view.navigate = original;
        if (!view._destroyed && selection && view.getAnnotationFromRange === selection)
          view.getAnnotationFromRange = getAnnotation;
      } catch {
        /* 已关闭 */
      }
    };
  }

  destroy(): void {
    for (const release of this.entries.values()) release();
    this.entries.clear();
  }
}
