import { getPrimaryView } from "../reader-utils";
import { formulaGroups, getSdtBlockSourceInfo } from "../outline-sdt-geometry";
import { renderRegion } from "../vision";

export interface SdtBlockSource {
  pageIndex: number;
  rect: number[];
}

const formulaSources = new WeakMap<Element, SdtBlockSource>();

/** 注册合并公式块的原 PDF 源码区域（供灯箱高清重渲染、框选与批注回显统一查询）。 */
export function registerFormulaSource(figure: Element, source: SdtBlockSource): void {
  formulaSources.set(figure, source);
}

/** 统一解析 SDT 元素对应的原 PDF 区域：优先合并公式注册表，其次回退到原生 `[data-ref-path]`。 */
export function resolveSdtSource(
  el: Element | null | undefined,
  structure?: any,
  refPath?: string,
): SdtBlockSource | null {
  if (el) {
    const registered = formulaSources.get(el);
    if (registered) return registered;
  }
  const path = refPath ?? el?.getAttribute?.("data-ref-path") ?? "";
  if (path && structure) {
    return getSdtBlockSourceInfo(structure, path);
  }
  return null;
}

/** 若元素属于已被原图替换的合并公式块，返回对应的 `figure.gloss-formula` 容器。 */
export function resolveFormulaFigure(el: Element | null | undefined): HTMLElement | null {
  const part = el?.closest("[data-gloss-replaced]")?.getAttribute("data-gloss-part");
  if (!part || !el) return null;
  return (
    (el.ownerDocument.getElementById("gloss-formula-" + part)
      ?.parentElement as HTMLElement | null) ?? null
  );
}

/** 原图加载完成才替换显示。保留原生块，划词或跳转时可还原。 */
export function showFormulaText(el: Element | null): void {
  const block = el?.closest("[data-gloss-part]");
  if (!block) return;
  const id = block.getAttribute("data-gloss-part");
  const control = block.ownerDocument.getElementById("gloss-formula-" + id);
  if (control?.getAttribute("aria-expanded") === "false") control.click();
}

export async function renderFormulas(
  reader: any,
  structure: any,
  root: HTMLElement,
  signal: AbortSignal,
) {
  if (!reader || !Array.isArray(structure?.content)) return;
  const doc = root.ownerDocument;
  const groups = formulaGroups(structure.content);
  const renderer = getPrimaryView(reader)?._pdfRenderer;
  const rendered = new Map<number, string>();
  for (const group of groups) {
    if (signal.aborted || !root.isConnected) return;
    const parts: HTMLElement[] = [];
    for (let i = group.first; i <= group.last; i++) {
      const el = doc.getElementById("sdt-" + i);
      if (
        !el ||
        el.parentElement !== root ||
        (parts.length && parts.at(-1)?.nextElementSibling !== el)
      )
        break;
      parts.push(el);
    }
    if (parts.length !== group.last - group.first + 1) continue;
    try {
      // 优先复用 Zotero 的同页批量裁剪，旧版本或失败时走单块渲染。
      if (renderer?.renderRegionCrops && !rendered.has(group.first)) {
        const page = groups.filter((g) => g.pageIndex === group.pageIndex);
        const rects = Components.utils.cloneInto(
          page.map((g) => g.rect),
          reader._iframeWindow,
        );
        try {
          const images = await renderer.renderRegionCrops(group.pageIndex, rects);
          page.forEach((g, i) => {
            rendered.set(g.first, images[i] || "");
          });
        } catch {
          page.forEach((g) => {
            rendered.set(g.first, "");
          });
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
      const [sr0, , sr2] = source.rect;
      if (sr0 !== undefined && sr2 !== undefined) {
        img.style.width = (sr2 - sr0) / 10 + "em";
      }
      img.alt = "公式与上下文，第 " + source.pageLabel + " 页";
      await img.decode();
      if (signal.aborted || !root.isConnected) return;
      const figure = doc.createElement("figure");
      figure.className = "gloss-formula";
      registerFormulaSource(figure, { pageIndex: source.pageIndex, rect: source.rect });
      const button = doc.createElement("button");
      button.id = "gloss-formula-" + group.first;
      const toggle = (text: boolean) => {
        img.hidden = text;
        button.textContent = text ? "显示原图" : "选择文字";
        button.setAttribute("aria-expanded", String(text));
        for (const part of parts) part.toggleAttribute("data-gloss-replaced", !text);
      };
      button.onclick = () => toggle(!img.hidden);
      figure.append(img, button);
      parts[0]?.before(figure);
      for (const part of parts) part.setAttribute("data-gloss-part", String(group.first));
      toggle(false);
      signal.addEventListener(
        "abort",
        () => {
          figure.remove();
          for (const part of parts) {
            part.removeAttribute("data-gloss-part");
            part.removeAttribute("data-gloss-replaced");
          }
        },
        { once: true },
      );
    } catch (e) {
      if (!signal.aborted) Zotero.debug("[Gloss] PDF formula: " + e);
    }
  }
}
