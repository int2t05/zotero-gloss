import { waive } from "../reader-utils";
import { formulaGroups } from "../outline-geometry";
import { renderRegion } from "../vision";

export const formulaSources = new WeakMap<Element, { pageIndex: number; rect: number[] }>();

/** 原图加载完成才替换显示。保留原生块，划词或跳转时可还原。 */
export function showFormulaText(el: Element | null): void {
  const block = el?.closest("[data-coread-part]");
  if (!block) return;
  const id = block.getAttribute("data-coread-part");
  const control = block.ownerDocument.getElementById("coread-formula-" + id);
  if (control?.getAttribute("aria-expanded") === "false") control.click();
}

export async function renderFormulas(reader: any, structure: any, root: HTMLElement, signal: AbortSignal) {
  if (!reader || !Array.isArray(structure?.content)) return;
  const doc = root.ownerDocument;
  const groups = formulaGroups(structure.content);
  const renderer = waive(reader._internalReader)?._primaryView?._pdfRenderer;
  const rendered = new Map<number, string>();
  for (const group of groups) {
    if (signal.aborted || !root.isConnected) return;
    const parts: HTMLElement[] = [];
    for (let i = group.first; i <= group.last; i++) {
      const el = doc.getElementById("sdt-" + i);
      if (!el || el.parentElement !== root || (parts.length && parts.at(-1)?.nextElementSibling !== el)) break;
      parts.push(el);
    }
    if (parts.length !== group.last - group.first + 1) continue;
    try {
      // 优先复用 Zotero 的同页批量裁剪，旧版本或失败时走单块渲染。
      if (renderer?.renderRegionCrops && !rendered.has(group.first)) {
        const page = groups.filter(g => g.pageIndex === group.pageIndex);
        const rects = Components.utils.cloneInto(page.map(g => g.rect), reader._iframeWindow);
        try {
          const images = await renderer.renderRegionCrops(group.pageIndex, rects);
          page.forEach((g, i) => rendered.set(g.first, images[i] || ""));
        } catch {
          page.forEach(g => rendered.set(g.first, ""));
        }
      }
      if (signal.aborted) return;
      const dataUrl = rendered.get(group.first);
      const source = dataUrl
        ? { ...group, dataUrl, pageLabel: String(group.pageIndex + 1) }
        : await renderRegion(reader, group.pageIndex, group.rect, 1600);
      if (signal.aborted) return;
      const img = doc.createElement("img");
      img.src = source.dataUrl;
      // 以论文常用 10pt 正文为基准，避免不同宽度的公式被强制拉成一样大。
      img.style.width = (source.rect[2] - source.rect[0]) / 10 + "em";
      img.alt = "公式与上下文，第 " + source.pageLabel + " 页";
      await img.decode();
      if (signal.aborted || !root.isConnected) return;
      const figure = doc.createElement("figure");
      figure.className = "coread-formula";
      formulaSources.set(figure, { pageIndex: source.pageIndex, rect: source.rect });
      const button = doc.createElement("button");
      button.id = "coread-formula-" + group.first;
      const toggle = (text: boolean) => {
        img.hidden = text;
        button.textContent = text ? "显示原图" : "选择文字";
        button.setAttribute("aria-expanded", String(text));
        for (const part of parts) part.toggleAttribute("data-coread-replaced", !text);
      };
      button.onclick = () => toggle(!img.hidden);
      figure.append(img, button);
      parts[0].before(figure);
      for (const part of parts) part.setAttribute("data-coread-part", String(group.first));
      toggle(false);
      signal.addEventListener("abort", () => {
        figure.remove();
        for (const part of parts) {
          part.removeAttribute("data-coread-part");
          part.removeAttribute("data-coread-replaced");
        }
      }, { once: true });
    } catch (e) {
      if (!signal.aborted) Zotero.debug("[CoRead] PDF formula: " + e);
    }
  }
}
