/**
 * Floating result card for selection quick actions, positioned near the
 * reader's selection popup. Content is chat.html?mode=quick.
 */
import { getPref, setPref } from "../platform/config";
import { clamp, ensureStylesheet, h } from "../platform/ui/dom";
import { BRAND, logoMark } from "../platform/ui/mark";
import {
  attachResizeHandles,
  bindPointerDrag,
  computeResizeRect,
} from "../platform/ui/pointer-drag";

const MIN_W = 300;
const MIN_H = 180;
const FIT_MIN_W = 240;
const FIT_MIN_H = 96;
const HEADER_H = 28;

/** Initial size for a translation card from the source text length (CJK-aware width). */
function fitSize(chars: number): { w: number; h: number } {
  const w = chars < 40 ? 280 : chars < 160 ? 360 : chars < 500 ? 440 : 520;
  const perLine = (w - 36) / 7.2; // ~7px per Latin char at 13.5px
  const lines = Math.ceil(chars / perLine) * 2 + 2; // quote + translation
  return { w, h: HEADER_H + 40 + lines * 20 };
}

export class QuickCard {
  private doc: Document;
  private root: HTMLElement;
  private card: HTMLElement;
  private titleEl: HTMLElement;
  private frame: HTMLIFrameElement | null = null;
  /** Auto-fit mode (translations): size follows the content until the user resizes. */
  private fit = false;
  private fitTimer: ReturnType<typeof setInterval> | undefined;
  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !this.card.hidden) this.close();
  };

  constructor(
    private win: ZoteroMainWindow,
    private onClose: () => void,
    private onOpenPanel: () => void,
  ) {
    this.doc = win.document;
    ensureStylesheet(this.doc);
    this.root = h(this.doc, "div", { id: "gloss-quick-root", class: "gl-root" });
    this.titleEl = h(this.doc, "span", { class: "gl-title", text: BRAND });
    const btn = (label: string, title: string, fn: () => void) => {
      const b = h(this.doc, "button", { class: "gl-btn", title, text: label });
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        fn();
      });
      b.addEventListener("pointerdown", (e) => e.stopPropagation());
      return b;
    };
    const header = h(this.doc, "div", { class: "gl-header" }, [
      h(this.doc, "span", { class: "gl-logo", title: BRAND }, [logoMark(this.doc, 12)]),
      this.titleEl,
      btn("⇱", "在聊天面板中继续", () => {
        this.onOpenPanel();
      }),
      btn("✕", "关闭 (Esc)", () => this.close()),
    ]);
    header.addEventListener("pointerdown", (e) => this.startDrag(e as PointerEvent));
    const shield = h(this.doc, "div", { class: "gl-shield" });
    this.card = h(this.doc, "div", { class: "gl-card", hidden: "true" }, [header, shield]);
    attachResizeHandles(this.doc, this.card, (e, dir) => this.startResize(e, dir));
    this.root.append(this.card);
    this.doc.documentElement.appendChild(this.root);
    win.addEventListener("keydown", this.onKey, true);
  }

  /**
   * Show near an anchor rect (main-window coordinates). With `fitText` (translations) the card
   * is sized from the text length and then follows its content height, instead of reusing the
   * remembered size of the chat-style card.
   */
  open(
    title: string,
    anchor: { left: number; top: number; bottom: number } | null,
    opts?: { fitText?: number },
  ): void {
    this.titleEl.textContent = title;
    if (!this.frame) {
      this.frame = h(this.doc, "iframe", {
        class: "gl-frame",
        src: `chrome://gloss/content/chat.html?mode=quick&v=${__BUILD_ID__}`,
      }) as HTMLIFrameElement;
      this.card.append(this.frame);
    }
    const W = this.win.innerWidth;
    const H = this.win.innerHeight;
    this.stopFit();
    const fitText = opts?.fitText;
    this.fit = !!fitText;
    const saved = fitText ? fitSize(fitText) : this.savedSize();
    const w = clamp(saved.w, this.fit ? FIT_MIN_W : MIN_W, W - 20);
    const hgt = clamp(saved.h, this.fit ? FIT_MIN_H : MIN_H, H - 20);
    this.card.classList.toggle("gl-card-fit", this.fit);
    let left = anchor ? anchor.left : W / 2 - w / 2;
    let top = anchor ? anchor.bottom + 8 : H / 3;
    if (anchor && top + hgt > H - 10) top = anchor.top - hgt - 8;
    left = clamp(left, 10, W - w - 10);
    top = clamp(top, 10, H - hgt - 10);
    Object.assign(this.card.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${w}px`,
      height: `${hgt}px`,
    });
    this.card.hidden = false;
    if (this.fit) {
      this.anchorTop = anchor ? { top: anchor.top, bottom: anchor.bottom } : null;
      this.fitTimer = setInterval(() => this.fitToContent(), 150);
    }
  }

  private anchorTop: { top: number; bottom: number } | null = null;

  private stopFit(): void {
    clearInterval(this.fitTimer);
    this.fitTimer = undefined;
  }

  /** Grow / shrink the card to its content (header + quote + translation + actions). */
  private fitToContent(): void {
    if (!this.fit || this.card.hidden) {
      this.stopFit();
      return;
    }
    try {
      const doc = this.frame?.contentDocument;
      const app = doc?.querySelector(".app") as HTMLElement | null;
      if (!app) return;
      let content = 0;
      for (const c of Array.from(app.children) as HTMLElement[]) {
        content += c.classList.contains("scroll") ? c.scrollHeight : c.offsetHeight;
      }
      const H = this.win.innerHeight;
      const want = clamp(content + HEADER_H + 2, FIT_MIN_H, Math.round(H * 0.7));
      const r = this.card.getBoundingClientRect();
      if (Math.abs(want - r.height) < 3) return;
      let top = r.top;
      // Keep the card next to the passage: if it grows past the bottom, open above the anchor
      if (top + want > H - 10)
        top = this.anchorTop
          ? Math.max(10, this.anchorTop.top - want - 8)
          : Math.max(10, H - want - 10);
      this.card.style.height = `${want}px`;
      this.card.style.top = `${top}px`;
    } catch {
      // frame not ready
    }
  }

  private savedSize(): { w: number; h: number } {
    try {
      const v: unknown = JSON.parse(getPref<string>("cardSize") || "{}");
      if (
        typeof v === "object" &&
        v !== null &&
        "w" in v &&
        "h" in v &&
        typeof v.w === "number" &&
        typeof v.h === "number" &&
        v.w &&
        v.h
      ) {
        return { w: v.w, h: v.h };
      }
    } catch {
      // ignore
    }
    return { w: 440, h: 380 };
  }

  private startResize(e: PointerEvent, dir: string): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    const r = this.card.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, l: r.left, t: r.top, w: r.width, h: r.height };
    this.root.classList.add("gl-dragging");
    // A manual resize ends auto-fit; the fitted card never overwrites the chat-card size
    const fitted = this.fit;
    this.fit = false;
    this.stopFit();
    bindPointerDrag(target, e, {
      onMove: (ev) => {
        const next = computeResizeRect(
          { l: start.l, t: start.t, w: start.w, h: start.h },
          dir,
          ev.clientX - start.x,
          ev.clientY - start.y,
          MIN_W,
          MIN_H,
        );
        Object.assign(this.card.style, {
          left: `${next.l}px`,
          top: `${Math.max(0, next.t)}px`,
          width: `${next.w}px`,
          height: `${next.h}px`,
        });
      },
      onEnd: () => {
        this.root.classList.remove("gl-dragging");
        if (fitted) return;
        const fr = this.card.getBoundingClientRect();
        setPref("cardSize", JSON.stringify({ w: Math.round(fr.width), h: Math.round(fr.height) }));
      },
    });
  }

  get isOpen(): boolean {
    return !this.card.hidden;
  }

  close(): void {
    this.stopFit();
    if (this.card.hidden) return;
    this.card.hidden = true;
    this.onClose();
  }

  private startDrag(e: PointerEvent): void {
    if (e.button !== 0) return;
    const target = e.currentTarget as HTMLElement;
    const rect = this.card.getBoundingClientRect();
    const off = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    this.root.classList.add("gl-dragging");
    bindPointerDrag(target, e, {
      onMove: (ev) => {
        this.card.style.left = `${clamp(ev.clientX - off.x, 0, this.win.innerWidth - 80)}px`;
        this.card.style.top = `${clamp(ev.clientY - off.y, 0, this.win.innerHeight - 30)}px`;
      },
      onEnd: () => {
        this.root.classList.remove("gl-dragging");
      },
    });
  }

  destroy(): void {
    this.stopFit();
    this.win.removeEventListener("keydown", this.onKey, true);
    this.root.remove();
  }
}
