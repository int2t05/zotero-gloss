import { selectionToolbar, TOOLBAR_STYLE } from "../../shared/selection-toolbar";
import { SIDEBAR_ICON_SVG } from "../platform/ui/icons";
import { buildOrthogonalTags, readingColors, colorRoles } from "../../shared/reading-colors";
import { saveSelectionAsHighlight } from "../annotation/annotate";
/**
 * Reader integration: AI action row inside the text-selection popup, and a
 * toolbar button that toggles the chat panel.
 */
import { getSettings, type QuickAction } from "../platform/config";
import { getCurrentPageIndex, waive } from "../platform/reader-utils";
import type { Selection } from "./quick";
import { BRAND, BRAND_ZH, logoMark } from "../platform/ui/mark";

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
  gap: var(--gl-toolbar-gap);
}
.gl-sel-wrap [hidden] { display:none !important; }
.gl-sel-grid {
  display: grid;
  gap: var(--gl-toolbar-gap);
  width: 100%;
}
.gl-sel-btn {
  appearance: none;
  box-sizing: border-box;
  border: 1px solid var(--material-border, var(--color-border50, rgba(127, 127, 127, 0.2)));
  background: transparent;
  color: var(--fill-secondary, var(--color-text-secondary, inherit));
  border-radius: var(--gl-toolbar-radius);
  height: var(--gl-toolbar-size);
  padding: 0 var(--gl-toolbar-padding);
  font-size: var(--gl-toolbar-font);
  line-height: normal;
  font-family: inherit;
  font-weight: 500;
  cursor: pointer;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: none;
}
.gl-sel-btn:hover {
  background: var(--gl-toolbar-hover);
  color: var(--fill-primary, var(--color-text, inherit));
}
`.trim();
  (doc.head || doc.documentElement)?.append(style);
}

export interface ReaderHookHost {
  pluginID: string;
  runQuickAction(
    reader: ZoteroReader,
    action: QuickAction | "ask" | "quote",
    sel: Selection,
    anchor: DOMRect | null,
  ): void;
  togglePanel(): void;
  toggleOutline(): void;
  startRegionAsk(reader: ZoteroReader): void;
  askImageAnnotation(reader: ZoteroReader, key: string): void;
}

function anchorRect(reader: ZoteroReader, el: Element): DOMRect | null {
  try {
    const r = el.getBoundingClientRect();
    const iframe = reader._iframe;
    if (!iframe) return null;
    const win = Zotero.getMainWindow();
    if (!win) return null;
    const f = iframe.getBoundingClientRect();
    return new win.DOMRect(f.left + r.left, f.top + r.top, r.width, r.height);
  } catch {
    return null;
  }
}

export function registerReaderHooks(host: ReaderHookHost): void {
  Zotero.Reader.registerEventListener(
    "renderTextSelectionPopup",
    (event: ZoteroReaderEventParams) => {
      const { reader, doc, params, append } = event;
      if (!params?.annotation || !append) return;
      let sel: Selection;
      try {
        const a = waive<NonNullable<NonNullable<ZoteroReaderEventParams["params"]>["annotation"]>>(
          params.annotation,
        );
        sel = JSON.parse(
          JSON.stringify({
            text: a.text,
            position: a.position,
            sortIndex: a.sortIndex,
            pageLabel: a.pageLabel,
          }),
        ) as Selection;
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
      wrap.style.cssText = TOOLBAR_STYLE;
      const makeBtn = (text: string, title: string, fn: () => void) => {
        const b = doc.createElement("button");
        b.className = "gl-sel-btn";
        b.type = "button";
        b.title = title;
        // 鼠标按下时保留阅读器原选区，避免弹窗先于 click 关闭。
        b.addEventListener("mousedown", (e: MouseEvent) => e.preventDefault());
        b.textContent = text;
        b.addEventListener("click", (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
          fn();
        });
        return b;
      };

      const settings = getSettings();
      const layout = selectionToolbar(settings.quickActions);
      const bar = doc.createElement("div");
      bar.className = "gl-sel-grid";
      bar.style.gridTemplateColumns = `repeat(${layout.primary.length}, minmax(0,1fr))`;
      const more = doc.createElement("div");
      more.className = "gl-sel-grid";
      more.style.gridTemplateColumns = "repeat(4, minmax(0,1fr))";
      more.hidden = true;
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
      for (const [key, role] of Object.entries(colorRoles)) {
        const swatch = makeBtn("", role, () => {
          color = colors[key];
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
              const att = Zotero.Items.get(reader.itemID);
              if (!att) throw new Error("原附件不存在或已被删除");
              const names = buildOrthogonalTags({ extra: tags.value.split(/[,，]/) });
              await saveSelectionAsHighlight(att, sel, note.value, color, { type, tags: names });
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
        if (attachment) {
          for (const item of attachment.getAnnotations?.() || []) {
            for (const tag of item.getTags()) names.add(tag.tag);
          }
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
      let annotate: HTMLButtonElement;
      let options: HTMLButtonElement;
      const commands = {
        ask: () => host.runQuickAction(reader, "ask", sel, anchorRect(reader, wrap)),
        quote: () => host.runQuickAction(reader, "quote", sel, null),
        annotate: () => {
          more.hidden = true;
          toggleEditor();
          syncButtons();
        },
        // 原位切换，避免靠近视口下沿时二级菜单被原生弹窗裁掉。
        more: () => {
          editor.hidden = true;
          bar.hidden = true;
          more.hidden = false;
          syncButtons();
          more.querySelector("button")?.focus({ preventScroll: true });
        },
        back: () => {
          more.hidden = true;
          bar.hidden = false;
          syncButtons();
          options.focus({ preventScroll: true });
        },
      };
      for (const [row, buttons] of [
        [bar, layout.primary],
        [more, layout.more],
      ] as const) {
        for (const { label, title, action } of buttons) {
          const run =
            typeof action === "string"
              ? commands[action]
              : () => host.runQuickAction(reader, action, sel, anchorRect(reader, wrap));
          const button = makeBtn(label, title, run);
          if (action === "annotate") annotate = button;
          if (action === "more") options = button;
          row.append(button);
        }
      }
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
      wrap.append(bar, more, editor);
      append(wrap);
    },
    host.pluginID,
  );

  Zotero.Reader.registerEventListener(
    "renderToolbar",
    (event: ZoteroReaderEventParams) => {
      event.append?.(buildToolbarButtons(event.doc, host, event.reader));
    },
    host.pluginID,
  );

  Zotero.Reader.registerEventListener(
    "createAnnotationContextMenu",
    (event: ZoteroReaderEventParams) => {
      const { reader, params, append } = event;
      const item = Zotero.Items.get(reader.itemID);
      if (!item || !append) return;
      const libraryID = item.libraryID;
      const keys: string[] = Array.from(params?.ids || []);
      const imageKey = keys.find((k) => {
        const ann = Zotero.Items.getByLibraryAndKey(libraryID, k);
        return ann ? ann.annotationType === "image" : false;
      });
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

function buildToolbarButtons(
  doc: Document,
  host: ReaderHookHost,
  _reader: ZoteroReader,
): HTMLElement {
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

function readerDocs(): { reader: ZoteroReader; doc: Document }[] {
  const out: { reader: ZoteroReader; doc: Document }[] = [];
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
    for (const el of Array.from(doc.querySelectorAll(`.${TOOLBAR_CLASS}`))) {
      const section = el.parentElement;
      el.remove();
      if (section?.classList?.contains("section") && !section.childElementCount) section.remove();
    }
  }
}
