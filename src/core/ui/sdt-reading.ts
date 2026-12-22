import { renderFormulas } from "./sdt-formulas";
import type { Settings } from "../config";

import { readingRole, repeatedMargins } from "../reading-role";

export function revealReadingBlock(el: Element | null): void {
  const collapsed = el?.closest("[data-coread-collapsed]");
  if (!collapsed) return;
  let control = collapsed.previousElementSibling;
  while (control?.hasAttribute("data-coread-collapsed")) control = control.previousElementSibling;
  if (control?.matches(".coread-disclosure")) (control as HTMLElement).click();
}

export class ReadingLayout {
  private root?: HTMLElement;
  private style?: HTMLElement;
  private crops?: AbortController;
  private signature = "";
  private controls: HTMLButtonElement[] = [];

  sync(doc: Document | undefined, settings: Settings, reader: any, structure: any): void {
    const root = doc?.getElementById("sdt-content");
    const { readingStyle: mode, readingSize, readingWidth, readingLeading, readingSpacing } = settings;
    if (!doc || !root || !root.childElementCount || mode === "original") return this.destroy();
    const signature = [mode, readingSize, readingWidth, readingLeading, readingSpacing, root.lastElementChild?.getAttribute("data-ref-path")].join("-");
    if (root === this.root && signature === this.signature) return;
    this.destroy();
    this.root = root;
    this.signature = signature;
    let inReferences = false;
    let inBiography = false;
    let group: Element[] = [];
    const blocks = Array.from(root.children);
    const margins = repeatedMargins(blocks.filter(el => el.matches("p[data-ref-path]")).map(el => ({
      index: Number(el.getAttribute("data-ref-path")), text: el.textContent || "",
    })), structure);
    for (const el of blocks) {
      const index = Number(el.getAttribute("data-ref-path"));
      const text = el.textContent?.trim() || "";
      let role = readingRole(text, index) || (margins.has(index) ? "running" : "");
      if (/^H[1-6]$/.test(el.tagName)) inReferences = inBiography = false;
      if (inReferences && !role && el.matches("p") && !/^\[\d+\]/.test(text) &&
          /^[^.!?]{2,90}\breceived (?:the |his |her )?(?:B\.|M\.|Ph\.|bachelor|master|doctor)/i.test(text)) inBiography = true;
      if (inBiography && !role) role = "biography";
      if (inReferences && !role) role = "citation";
      if (role === "references") inReferences = true;
      if (/^[A-Z]$/.test(text) && el.previousElementSibling?.getAttribute("data-coread") === "section" &&
          /^[A-Z]\s/.test(el.nextElementSibling?.textContent || "")) role = "initial";
      if (role) el.setAttribute("data-coread", role);
      if (mode !== "focus" || (role !== "metadata" && role !== "running")) {
        group = [];
        continue;
      }
      if (group[0]?.getAttribute("data-coread") !== role) group = [];
      if (!group.length) {
        const blocks = group;
        const button = doc.createElement("button");
        button.className = "coread-disclosure";
        button.textContent = role === "metadata" ? "作者与出版信息" : "页眉与版权信息";
        button.setAttribute("aria-expanded", "false");
        button.addEventListener("click", () => {
          const expand = button.getAttribute("aria-expanded") !== "true";
          button.setAttribute("aria-expanded", String(expand));
          for (const block of blocks) block.toggleAttribute("data-coread-collapsed", !expand);
        });
        this.controls.push(button);
        el.before(button);
      }
      group.push(el);
      el.setAttribute("data-coread-collapsed", "");
    }
    const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
    const leading = clamp(readingLeading, 130, 220) / 100;
    this.style = doc.createElement("style");
    this.style.textContent = `
#sdt-content { max-width: ${clamp(readingWidth, 480, 1080)}px; margin-inline:auto; font-size:${clamp(readingSize, 12, 26)}px }
#sdt-content > :is(p,ol,ul) { line-height:${leading}; margin-block:${clamp(readingSpacing, 0, 36)}px; overflow-wrap:anywhere; text-align:start }
#sdt-content > :is(h1,h2,h3,h4,h5,h6,[data-coread=section]) { line-height:1.35; margin-block:1.65em .6em; font-weight:650; text-align:start }
#sdt-content > [data-coread=section] { font-size:1.35em }
#sdt-content > [data-coread=initial] { display:inline; float:none; font:inherit; margin:0; line-height:${leading} }
#sdt-content > [data-coread=initial] + p { display:inline; text-indent:0 }
#sdt-content > [data-coread=abstract] { border-inline-start:3px solid currentColor; padding-inline-start:1em }
#sdt-content > :is([data-coread=keywords],figcaption,.sdt-caption) { font-size:.92em; line-height:1.5 }
#sdt-content > :is([data-coread=metadata],[data-coread=running],[data-coread=citation],[data-coread=biography]) {
  font-size:.84em; line-height:1.45; text-align:start; margin-block:.55em; color:color-mix(in srgb,currentColor 74%,transparent)
}
#sdt-content > :is(figure,table) { max-width:100%; overflow-x:auto; margin-inline:auto }
#sdt-content > .sdt-math { overflow-x:auto; margin-block:1.2em; max-width:100% }
#sdt-content > :is([data-coread-collapsed],[data-coread-replaced]) { display:none !important }
#sdt-content > .coread-formula { margin:1em auto; max-width:100%; text-align:center }
.coread-formula img { max-width:100%; height:auto; cursor:zoom-in; vertical-align:middle; background:white }
.coread-formula img[hidden] { display:none }
.coread-formula { position:relative }
.coread-formula button[aria-expanded=false] { position:absolute; bottom:0; right:0; background:Canvas; color:CanvasText; border-radius:.4em; padding:.25em .5em }
.coread-formula:not(:hover,:focus-within) button[aria-expanded=false] { opacity:0 }
.coread-formula button { display:block; margin:0 auto; font:inherit; font-size:.76em; cursor:pointer; color:inherit; opacity:.7; border:none; background:none }
#sdt-content > .coread-disclosure { cursor:pointer; font:inherit; font-size:.8em; background:none; color:inherit; opacity:.75; border:none; padding:.3em 0 }
.coread-disclosure::before { content:"▸ " }
.coread-disclosure[aria-expanded=true]::before { content:"▾ " }
`;
    doc.head.append(this.style);
    this.crops = new AbortController();
    void renderFormulas(reader, structure, root, this.crops.signal);
  }

  destroy(): void {
    if (!this.root) return;
    try {
      this.crops?.abort();
      this.style?.remove();
      for (const button of this.controls) button.remove();
      for (const el of Array.from(this.root.querySelectorAll("[data-coread]"))) {
        el.removeAttribute("data-coread");
        el.removeAttribute("data-coread-collapsed");
      }
    } catch { /* 已关闭 */ }
    this.controls = [];
    this.root = this.style = undefined;
  }
}
