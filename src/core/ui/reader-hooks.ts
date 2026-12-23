import { SIDEBAR_ICON_SVG } from "./outline/native-sidebar";
import { readingColors, colorRoles } from "../../shared/reading-colors";
import { saveSelectionAsHighlight } from "../annotate";
/**
 * Reader integration: AI action row inside the text-selection popup, and a
 * toolbar button that toggles the chat panel.
 */
import { getSettings, type QuickAction } from "../config";
import { getCurrentPageIndex, waive } from "../reader-utils";
import type { Selection } from "../quick";
import { BRAND, BRAND_ZH, logoMark } from "./mark";

const SEL_POPUP_STYLE_ID = "gloss-selpopup-css";

function ensureSelectionPopupStyle(doc: Document): void {
  if (doc.getElementById(SEL_POPUP_STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = SEL_POPUP_STYLE_ID;
  style.textContent = `
.gl-sel-wrap {
  width: 100%;
  box-sizing: border-box;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--color-border50, rgba(127, 127, 127, 0.2));
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.gl-sel-wrap [hidden] { display:none !important; }
.gl-sel-grid {
  display: grid;
  gap: 4px;
  width: 100%;
}
.gl-sel-btn {
  appearance: none;
  border: 1px solid var(--color-border, rgba(127, 127, 127, 0.22));
  background: var(--color-button, rgba(127, 127, 127, 0.06));
  color: var(--fill-primary, inherit);
  border-radius: 5px;
  height: 24px;
  padding: 0 6px;
  font-size: 11.5px;
  line-height: 22px;
  font-family: inherit;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: none;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.gl-sel-btn:hover {
  background: color-mix(in srgb, var(--accent-blue, AccentColor, #2563eb) 12%, transparent);
  border-color: color-mix(in srgb, var(--accent-blue, AccentColor, #2563eb) 45%, transparent);
  color: var(--accent-blue, AccentColor, #2563eb);
}
:root[data-color-scheme="dark"] .gl-sel-btn:hover {
  background: color-mix(in srgb, var(--accent-blue, AccentColor, #58a6ff) 16%, transparent);
  border-color: color-mix(in srgb, var(--accent-blue, AccentColor, #58a6ff) 50%, transparent);
  color: var(--accent-blue, AccentColor, #58a6ff);
}
.gl-sel-btn.gl-sel-primary {
  background: color-mix(in srgb, var(--accent-blue, AccentColor, #2563eb) 10%, transparent);
  border-color: color-mix(in srgb, var(--accent-blue, AccentColor, #2563eb) 35%, transparent);
  color: var(--accent-blue, AccentColor, #2563eb);
}
:root[data-color-scheme="dark"] .gl-sel-btn.gl-sel-primary {
  background: color-mix(in srgb, var(--accent-blue, AccentColor, #58a6ff) 15%, transparent);
  border-color: color-mix(in srgb, var(--accent-blue, AccentColor, #58a6ff) 40%, transparent);
  color: var(--accent-blue, AccentColor, #58a6ff);
}
.gl-sel-btn.gl-sel-primary:hover {
  background: color-mix(in srgb, var(--accent-blue, AccentColor, #2563eb) 18%, transparent);
  border-color: color-mix(in srgb, var(--accent-blue, AccentColor, #2563eb) 60%, transparent);
}
.gl-sel-logo {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
}
`.trim();
  (doc.head || doc.documentElement)?.append(style);
}

export interface ReaderHookHost {
  pluginID: string;
  runQuickAction(
    reader: any,
    action: QuickAction | "ask" | "quote",
    sel: Selection,
    anchor: DOMRect | null,
  ): void;
  togglePanel(): void;
  toggleOutline(): void;
  startRegionAsk(reader: any): void;
  annotateRegion(reader: any): void;
  askImageAnnotation(reader: any, key: string): void;
}

function anchorRect(reader: any, el: Element): DOMRect | null {
  try {
    const r = el.getBoundingClientRect();
    const iframe = reader._iframe as Element | undefined;
    if (!iframe) return null;
    const f = iframe.getBoundingClientRect();
    return new (Zotero.getMainWindow().DOMRect)(f.left + r.left, f.top + r.top, r.width, r.height);
  } catch {
    return null;
  }
}

export function registerReaderHooks(host: ReaderHookHost): void {
  Zotero.Reader.registerEventListener(
    "renderTextSelectionPopup",
    (event: any) => {
      const { reader, doc, params, append } = event;
      let sel: Selection;
      try {
        const a = waive(params.annotation);
        sel = JSON.parse(
          JSON.stringify({
            text: a.text,
            position: a.position,
            sortIndex: a.sortIndex,
            pageLabel: a.pageLabel,
          }),
        );
      } catch {
        return;
      }
      if (!sel.text?.trim()) return;
      if (!sel.pageLabel) {
        const curPage = getCurrentPageIndex(reader);
        if (curPage !== null && curPage >= 0) sel.pageLabel = String(curPage + 1);
      }
      ensureSelectionPopupStyle(doc);
      const wrap = doc.createElement("div");
      wrap.className = "gl-sel-wrap";
      const makeBtn = (
        text: string,
        title: string,
        fn: () => void,
        opts?: { primary?: boolean; withLogo?: boolean },
      ) => {
        const b = doc.createElement("button");
        b.className = `gl-sel-btn${opts?.primary ? " gl-sel-primary" : ""}`;
        b.type = "button";
        b.title = title;
        // 鼠标按下时保留阅读器原选区，避免弹窗先于 click 关闭。
        b.addEventListener("mousedown", (e: MouseEvent) => e.preventDefault());
        if (opts?.withLogo) {
          const icon = doc.createElement("span");
          icon.className = "gl-sel-logo";
          icon.append(logoMark(doc, 12));
          b.append(icon);
        }
        const span = doc.createElement("span");
        span.textContent = text;
        b.append(span);
        b.addEventListener("click", (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
          fn();
        });
        return b;
      };

      const settings = getSettings();
      const actions = settings.quickActions;
      const translate = actions.find((a) => a.mode === "translate");
      const bar = doc.createElement("div");
      bar.className = "gl-sel-grid";
      bar.style.gridTemplateColumns = translate
        ? "repeat(4, minmax(0,1fr))"
        : "repeat(3, minmax(0,1fr))";
      const more = doc.createElement("div");
      more.className = "gl-sel-grid";
      more.style.gridTemplateColumns = "repeat(4, minmax(0,1fr))";
      more.hidden = true;
      const run = (action: QuickAction) =>
        host.runQuickAction(reader, action, sel, anchorRect(reader, wrap));
      if (translate)
        bar.append(
          makeBtn(translate.label, "翻译选中文字", () => run(translate), { primary: true }),
        );
      bar.append(
        makeBtn("问 AI", "针对选中文字提问", () =>
          host.runQuickAction(reader, "ask", sel, anchorRect(reader, wrap)),
        ),
      );
      for (const action of actions) {
        if (action !== translate)
          more.append(makeBtn(action.label, action.prompt.slice(0, 80), () => run(action)));
      }
      more.append(
        makeBtn("引用", "引用到 AI 对话栏", () => host.runQuickAction(reader, "quote", sel, null)),
      );
      const editor = doc.createElement("div");
      editor.hidden = true;
      const tags: HTMLInputElement = doc.createElement("input");
      tags.placeholder = "标签，逗号分隔";
      const note = doc.createElement("input");
      note.placeholder = "评论（可选）";
      for (const input of [tags, note]) {
        input.style.cssText = "box-sizing:border-box;width:100%;margin-block:2px";
        input.setAttribute("aria-label", input.placeholder);
      }
      const colors = readingColors(settings.readingColors);
      const palette: HTMLElement = doc.createElement("div");
      palette.style.cssText = "display:flex;gap:4px;margin:4px 0";
      let color = colors["purple"];
      let selectedRole = colorRoles.purple;
      for (const [key, role] of Object.entries(colorRoles)) {
        const swatch = makeBtn("", role, () => {
          color = colors[key];
          selectedRole = role;
          for (const b of Array.from(palette.children)) {
            b.textContent = b === swatch ? "✓" : "";
            b.setAttribute("aria-pressed", String(b === swatch));
          }
        });
        swatch.setAttribute("aria-label", role);
        swatch.setAttribute("aria-pressed", String(key === "purple"));
        swatch.style.cssText = "flex:1;padding:0;color:#111;background:" + colors[key];
        if (key === "purple") swatch.textContent = "✓";
        palette.append(swatch);
      }
      const saveRow = doc.createElement("div");
      saveRow.className = "gl-sel-grid";
      saveRow.style.gridTemplateColumns = "1fr 1fr";
      const status = doc.createElement("span");
      let saving = false;
      for (const type of ["highlight", "underline"] as const) {
        saveRow.append(
          makeBtn(type === "highlight" ? "高亮" : "下划线", "保存到 Zotero", async () => {
            if (saving) return;
            saving = true;
            try {
              const names = [
                ...new Set(
                  [...tags.value.split(/[,，]/), selectedRole].map((t) => t.trim()).filter(Boolean),
                ),
              ];
              await saveSelectionAsHighlight(
                Zotero.Items.get(reader.itemID),
                sel,
                note.value,
                color,
                { type, tags: names },
              );
              status.textContent = "✓ 已保存";
              saveRow.remove();
            } catch (e) {
              status.textContent = String(e);
              saving = false;
            }
          }),
        );
      }
      const suggestions = doc.createElement("div");
      editor.append(palette, tags, suggestions, note, saveRow, status);
      const toggleEditor = () => {
        editor.hidden = !editor.hidden;
        if (editor.hidden || suggestions.childElementCount) return;
        const attachment = Zotero.Items.get(reader.itemID);
        const names = new Set<string>();
        for (const item of attachment?.getAnnotations?.() || []) {
          for (const tag of item.getTags()) names.add(tag.tag);
        }
        for (const name of [...names].slice(0, 6)) {
          suggestions.append(
            makeBtn(name, "添加已有标签", () => {
              const current = tags.value
                .split(/[,，]/)
                .map((t) => t.trim())
                .filter(Boolean);
              tags.value = [...new Set([...current, name])].join(", ");
            }),
          );
        }
      };
      const annotate = makeBtn("批注", "高亮、下划线、评论与标签", () => {
        more.hidden = true;
        toggleEditor();
        syncButtons();
      });
      // 用同一行切换操作，避免靠近视口下沿时二级菜单被原生弹窗裁掉。
      const options = makeBtn("更多", "更多操作", () => {
        editor.hidden = true;
        bar.hidden = true;
        more.hidden = false;
        syncButtons();
        more.querySelector("button")?.focus({ preventScroll: true });
      });
      more.append(
        makeBtn("返回", "返回常用操作", () => {
          more.hidden = true;
          bar.hidden = false;
          syncButtons();
          options.focus({ preventScroll: true });
        }),
      );
      const syncButtons = () => {
        annotate.setAttribute("aria-expanded", String(!editor.hidden));
        options.setAttribute("aria-expanded", String(!more.hidden));
      };
      wrap.addEventListener(
        "keydown",
        (e: KeyboardEvent) => {
          if (e.key !== "Escape" || (editor.hidden && more.hidden)) return;
          e.preventDefault();
          e.stopPropagation();
          const focus = editor.hidden ? options : annotate;
          editor.hidden = more.hidden = true;
          bar.hidden = false;
          syncButtons();
          focus.focus({ preventScroll: true });
        },
        true,
      );
      syncButtons();
      bar.append(annotate, options);
      wrap.append(bar, more, editor);
      append(wrap);
    },
    host.pluginID,
  );

  Zotero.Reader.registerEventListener(
    "renderToolbar",
    (event: any) => {
      event.append(buildToolbarButtons(event.doc, host, event.reader));
    },
    host.pluginID,
  );

  Zotero.Reader.registerEventListener(
    "createAnnotationContextMenu",
    (event: any) => {
      const { reader, params, append } = event;
      const libraryID = Zotero.Items.get(reader.itemID)?.libraryID;
      const keys: string[] = Array.from(params.ids || []);
      const imageKey = keys.find(
        (k) => Zotero.Items.getByLibraryAndKey(libraryID, k)?.annotationType === "image",
      );
      if (!imageKey) return;
      append({
        label: `${BRAND_ZH} · 问 AI（这张图）`,
        onCommand: () => host.askImageAnnotation(reader, imageKey),
      });
    },
    host.pluginID,
  );
}

const TOOLBAR_CLASS = "gloss-toolbar";

function buildToolbarButtons(doc: any, host: ReaderHookHost, _reader: any): any {
  const wrap = doc.createElement("div");
  wrap.className = TOOLBAR_CLASS;
  wrap.style.cssText = "display:flex;align-items:center;gap:2px";
  const add = (svg: string, title: string, action: () => void) => {
    const button = doc.createElement("button");
    button.className = "toolbar-button";
    button.title = title;
    button.setAttribute("aria-label", title);
    button.style.cssText =
      "display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border-radius:5px";
    if (svg) button.innerHTML = svg;
    else button.append(logoMark(doc, 16));
    button.addEventListener("click", action);
    wrap.append(button);
    return button;
  };
  add("", BRAND + " 对话 (⌘/Ctrl+Shift+L)", () => host.togglePanel());
  add(SIDEBAR_ICON_SVG, "文章脉络", () => host.toggleOutline());
  return wrap;
}

function readerDocs(): { reader: any; doc: any }[] {
  const out: { reader: any; doc: any }[] = [];
  for (const reader of Zotero.Reader._readers || []) {
    try {
      const doc = reader._iframeWindow?.document;
      if (doc) out.push({ reader, doc });
    } catch {
      // reader not ready / closed
    }
  }
  return out;
}

/**
 * Reader toolbars only fire "renderToolbar" when a reader is created, so tabs
 * that were already open when the plugin started (install / update) get the
 * buttons injected directly.
 */
export function injectToolbarIntoOpenReaders(host: ReaderHookHost): void {
  for (const { reader, doc } of readerDocs()) {
    const sections = doc.querySelector(".toolbar .end .custom-sections");
    if (!sections || sections.querySelector(`.${TOOLBAR_CLASS}`)) continue;
    const section = doc.createElement("div");
    section.className = "section";
    section.append(buildToolbarButtons(doc, host, reader));
    sections.append(section);
  }
}

/** Remove our buttons from open readers (on shutdown, so no dead buttons remain). */
export function removeToolbarFromReaders(): void {
  for (const { doc } of readerDocs()) {
    doc.getElementById(SEL_POPUP_STYLE_ID)?.remove();
    for (const popup of doc.querySelectorAll(".gl-sel-wrap")) popup.remove();
    for (const el of Array.from(doc.querySelectorAll(`.${TOOLBAR_CLASS}`)) as any[]) {
      const section = el.parentElement;
      el.remove();
      if (section?.classList?.contains("section") && !section.childElementCount) section.remove();
    }
  }
}
