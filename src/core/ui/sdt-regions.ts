import { cropAnnotationBox } from "../outline-sdt-geometry";
import { waive } from "../reader-utils";
import { resolveSdtSource } from "./sdt-formulas";

/** Zotero 重排视图只提供文本范围。局部图片用原 PDF 坐标回显，不重复存储批注。 */
export class ReadingRegions {
  private filter: { manager: any; types: string[]; win: any } | undefined;
  private style: HTMLStyleElement | undefined;
  private marks = new Map<string, HTMLElement>();

  sync(reader: any, view: any) {
    const doc: Document | undefined = waive(view?._iframeDocument);
    if (!doc) return this.destroy();
    const ir = waive(reader._internalReader);
    const manager = ir?._annotationManager;
    if (this.filter && this.filter.manager !== manager) this.destroy();
    const types = manager?._filter?.enabledTypes;
    // Zotero 在开启阅读模式时过滤掉已有图片批注。仅扩展默认类型，保留用户的搜索、标签和颜色筛选。
    if (types?.join(",") === "highlight,underline,note" && manager.setFilter) {
      this.filter = { manager, types: Array.from(types), win: reader._iframeWindow };
      void manager.setFilter(
        Components.utils.cloneInto({ enabledTypes: [...types, "image"] }, reader._iframeWindow),
      );
    }
    const areas = ir?._state?.annotations?.filter(
      (a: any) => a.type === "image" && !a._hidden && a.position?.rects?.length === 1,
    );
    if (!areas?.length || ir._state.showAnnotations === false) return this.clearMarks();
    if (this.style?.ownerDocument !== doc) {
      this.clearMarks();
      this.style = doc.createElement("style");
      this.style.textContent = "figure:has(> .gloss-area) { position:relative }";
      doc.head.append(this.style);
    }
    const active = new Set<string>();
    for (const figure of doc.querySelectorAll<HTMLElement>(
      "figure.gloss-formula, figure.sdt-source-crop[data-ref-path]",
    )) {
      const source = resolveSdtSource(figure, view._structure, figure.dataset["refPath"]);
      if (!source) continue;
      const page = view._structure.catalog?.pages?.[source.pageIndex];
      const images = figure.querySelectorAll<HTMLImageElement>("img:not([hidden])");
      if (images.length !== 1) continue;
      const img = images[0];
      if (!img) continue;
      for (const area of areas) {
        if (area.position.pageIndex !== source.pageIndex || active.has(area.id)) continue;
        const box = cropAnnotationBox(source.rect, area.position.rects[0], page?.rotation);
        if (!box || !img.offsetWidth || !img.offsetHeight) continue;
        let mark = this.marks.get(area.id);
        if (mark?.parentNode !== figure) {
          mark?.remove();
          mark = doc.createElement("span");
          mark.style.cssText = "position:absolute;pointer-events:none;outline:2px solid;z-index:1";
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.textContent = "↗";
          btn.style.cssText =
            "position:absolute;right:0;top:0;pointer-events:auto;opacity:1;background:Canvas;color:CanvasText;border:0;cursor:pointer;font:12px/16px sans-serif";
          btn.onclick = (e) => {
            e.stopPropagation();
            ir.toggleSidebar(true);
            ir.setSidebarView("annotations");
            ir.setSelectedAnnotations(
              Components.utils.cloneInto([area.id], reader._iframeWindow),
              true,
            );
          };
          mark.append(btn);
          mark.className = "gloss-area";
          figure.append(mark);
          this.marks.set(area.id, mark);
        }
        const button = mark.firstElementChild as HTMLElement;
        button.title = area.comment || "查看图片批注";
        const f = figure.getBoundingClientRect(),
          i = img.getBoundingClientRect();
        const scale = f.width / figure.offsetWidth;
        Object.assign(mark.style, {
          color: area.color,
          left: (i.left - f.left + i.width * box.left) / scale + "px",
          top: (i.top - f.top + i.height * box.top) / scale + "px",
          width: (i.width * (box.right - box.left)) / scale + "px",
          height: (i.height * (box.bottom - box.top)) / scale + "px",
        });
        active.add(area.id);
      }
    }
    for (const [id, el] of this.marks) {
      if (active.has(id)) continue;
      el.remove();
      this.marks.delete(id);
    }
  }

  destroy() {
    this.clearMarks();
    if (!this.filter) return;
    const { manager, win, types } = this.filter;
    this.filter = undefined;
    try {
      if (manager._filter.enabledTypes?.join(",") === [...types, "image"].join(",")) {
        void manager.setFilter(Components.utils.cloneInto({ enabledTypes: types }, win));
      }
    } catch {
      /* 阅读器窗口已关闭 */
    }
  }

  private clearMarks() {
    try {
      for (const el of this.marks.values()) el.remove();
      this.style?.remove();
    } catch {
      /* 切回 PDF 时原 iframe 可能已销毁 */
    }
    this.marks.clear();
    this.style = undefined;
  }
}
