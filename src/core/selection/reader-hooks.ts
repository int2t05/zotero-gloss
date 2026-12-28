import { removeDockedToolbarStyle, syncDockedToolbar } from "./docked-toolbar";
import { errorMessage } from "../../shared/error-message";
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
  --gl-sel-accent: var(--accent-blue, AccentColor);
  --gl-sel-surface: var(--material-button, var(--color-background, Canvas));
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--fill-primary, var(--color-text, CanvasText));
  font-size: var(--gl-toolbar-font);
}
.gl-sel-wrap [hidden] { display: none !important; }
.gl-sel-wrap .gl-sel-grid {
  display: grid;
  gap: var(--gl-toolbar-gap);
}
/* 盒模型与对齐在此写全，不依赖阅读器对裸控件的样式。 */
.gl-sel-wrap :is(button, input) {
  appearance: none;
  box-sizing: border-box;
  display: block;
  width: auto;
  min-width: 0;
  margin: 0;
  border: 0;
  color: inherit;
  font: inherit;
  line-height: normal;
}
.gl-sel-wrap button {
  overflow: hidden;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.gl-sel-wrap :is(button, input):focus-visible {
  outline: 2px solid var(--gl-sel-accent);
  outline-offset: 1px;
}
.gl-sel-wrap .gl-sel-btn {
  height: var(--gl-toolbar-size);
  padding: 0 2px;
  border-radius: var(--gl-toolbar-radius);
  background: var(--gl-sel-surface);
  box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 0.5px 2px rgba(0, 0, 0, 0.28);
  font-weight: 500;
}
.gl-sel-wrap :is(.gl-sel-btn, .gl-sel-tag):not([aria-disabled="true"]):hover {
  background-image: linear-gradient(var(--gl-toolbar-hover), var(--gl-toolbar-hover));
}
/* 鼠标按下已阻止默认行为，Gecko 不再进入 :active，由 data-pressed 补上。 */
.gl-sel-wrap :is(.gl-sel-btn, .gl-sel-tag):not([aria-disabled="true"]):is(:active, [data-pressed]) {
  background-image:
    linear-gradient(var(--gl-toolbar-hover), var(--gl-toolbar-hover)),
    linear-gradient(var(--gl-toolbar-hover), var(--gl-toolbar-hover));
  box-shadow: inset 0 0 0 1px var(--gl-toolbar-hover);
}
.gl-sel-wrap .gl-sel-btn[aria-expanded="true"] {
  background-color: color-mix(in srgb, var(--gl-sel-accent) 16%, var(--gl-sel-surface));
  box-shadow: inset 0 0 0 1px var(--gl-sel-accent);
}
.gl-sel-wrap .gl-sel-btn[aria-disabled="true"] {
  opacity: 0.5;
  cursor: default;
}
/* 零宽加满宽下限：长标签与报错只按弹窗现有宽度换行，不参与撑宽。 */
.gl-sel-wrap .gl-sel-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 0;
  min-width: 100%;
}
.gl-sel-wrap .gl-sel-palette {
  display: flex;
  justify-content: center;
  gap: var(--gl-toolbar-gap);
}
/* 色点只填内容区，内边距留给同心选中环，对比度取决于弹窗底色而非色点颜色。 */
.gl-sel-wrap .gl-sel-swatch {
  width: 24px;
  height: 24px;
  padding: 4px;
  border-radius: 50%;
  background-clip: content-box;
}
.gl-sel-wrap .gl-sel-swatch:hover {
  box-shadow: inset 0 0 0 2px var(--gl-toolbar-hover);
}
.gl-sel-wrap .gl-sel-swatch[aria-pressed="true"] {
  box-shadow: inset 0 0 0 2px currentColor;
}
.gl-sel-wrap .gl-sel-input {
  height: 24px;
  padding: 0 7px;
  border: var(--material-border, 1px solid rgba(127, 127, 127, 0.4));
  border-radius: 5px;
  background: var(--material-background, var(--color-background, Canvas));
}
.gl-sel-wrap .gl-sel-input::placeholder {
  color: inherit;
  opacity: 0.68;
}
.gl-sel-wrap .gl-sel-input:focus-visible {
  outline-offset: -1px;
}
.gl-sel-wrap .gl-sel-tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--gl-toolbar-gap);
}
.gl-sel-wrap .gl-sel-tags:empty { display: none; }
.gl-sel-wrap .gl-sel-tag {
  height: 20px;
  max-width: 112px;
  padding: 0 8px;
  border-radius: 10px;
  background-color: var(--fill-quinary, rgba(127, 127, 127, 0.12));
  font-size: 11px;
}
.gl-sel-wrap .gl-sel-editor .gl-sel-btn { height: 24px; }
.gl-sel-wrap .gl-sel-status {
  --gl-sel-tone: transparent;
  padding: 4px 7px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--gl-sel-tone) 18%, transparent);
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.gl-sel-wrap .gl-sel-status[data-state="saved"] { --gl-sel-tone: var(--accent-green, green); }
.gl-sel-wrap .gl-sel-status[data-state="error"] { --gl-sel-tone: var(--accent-red, red); }
/* 空状态仍留在无障碍树中，首条反馈才会被读出。 */
.gl-sel-wrap .gl-sel-status:empty {
  margin-top: -6px;
  padding: 0;
}
`.trim();
  (doc.head || doc.documentElement)?.append(style);
}

export interface ReaderHookHost {
  panel: { readonly doc: Document; readonly isDockedOpen: boolean } | null;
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

type ReaderEventListener = (event: ZoteroReaderEventParams) => void;
const registeredListeners: Array<{ event: string; callback: ReaderEventListener }> = [];

function registerListener(event: string, callback: ReaderEventListener, pluginID: string): void {
  Zotero.Reader.registerEventListener(event, callback, pluginID);
  registeredListeners.push({ event, callback });
}

function unregisterListeners(): void {
  for (const { event, callback } of registeredListeners.splice(0)) {
    try {
      Zotero.Reader.unregisterEventListener?.(event, callback);
    } catch (e) {
      Zotero.logError(e);
    }
  }
}

export function registerReaderHooks(host: ReaderHookHost): void {
  unregisterListeners();
  registerListener(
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
      const makeBtn = (text: string, title: string, fn: (e: MouseEvent) => void) => {
        const b = doc.createElement("button");
        b.className = "gl-sel-btn";
        b.type = "button";
        b.title = title;
        // 鼠标按下时保留阅读器原选区，避免弹窗先于 click 关闭。
        b.addEventListener("mousedown", (e: MouseEvent) => {
          e.preventDefault();
          if (e.button === 0) b.toggleAttribute("data-pressed", true);
        });
        for (const end of ["mouseup", "mouseleave"]) {
          b.addEventListener(end, () => b.toggleAttribute("data-pressed", false));
        }
        b.textContent = text;
        b.addEventListener("click", (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          fn(e);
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
      editor.className = "gl-sel-editor";
      editor.hidden = true;
      const tags: HTMLInputElement = doc.createElement("input");
      tags.placeholder = "标签，逗号分隔";
      const note = doc.createElement("input");
      note.placeholder = "评论（可选）";
      for (const input of [tags, note]) {
        input.className = "gl-sel-input";
        input.setAttribute("aria-label", input.placeholder);
      }
      const colors = readingColors(settings.readingColors);
      const palette: HTMLElement = doc.createElement("div");
      palette.className = "gl-sel-palette";
      palette.setAttribute("role", "group");
      palette.setAttribute("aria-label", "批注颜色");
      let color = colors["purple"];
      for (const [key, role] of Object.entries(colorRoles)) {
        const swatch = makeBtn("", role, () => {
          color = colors[key];
          for (const b of Array.from(palette.children)) {
            b.setAttribute("aria-pressed", String(b === swatch));
          }
        });
        swatch.className = "gl-sel-swatch";
        swatch.setAttribute("aria-label", role);
        swatch.setAttribute("aria-pressed", String(key === "purple"));
        swatch.style.backgroundColor = colors[key] ?? "";
        palette.append(swatch);
      }
      const saveRow = doc.createElement("div");
      saveRow.className = "gl-sel-grid";
      saveRow.style.gridTemplateColumns = "1fr 1fr";
      const status = doc.createElement("div");
      status.className = "gl-sel-status";
      status.setAttribute("role", "status");
      let saving = false;
      const report = (state: "saving" | "saved" | "error", text: string) => {
        saving = state === "saving";
        status.dataset["state"] = state;
        status.textContent = text;
        // 不用 disabled：按钮失焦后 Escape 与重试都会断开。
        for (const b of Array.from(saveRow.children))
          b.setAttribute("aria-disabled", String(saving));
      };
      for (const type of ["highlight", "underline"] as const) {
        saveRow.append(
          makeBtn(type === "highlight" ? "高亮" : "下划线", "保存到 Zotero", async () => {
            if (saving) return;
            report("saving", "正在保存…");
            try {
              const att = Zotero.Items.get(reader.itemID);
              if (!att) throw new Error("原附件不存在或已被删除");
              const names = buildOrthogonalTags({ extra: tags.value.split(/[,，]/) });
              await saveSelectionAsHighlight(att, sel, note.value, color, { type, tags: names });
              report("saved", "✓ 已保存");
              if (saveRow.contains(doc.activeElement)) annotate.focus({ preventScroll: true });
              saveRow.remove();
            } catch (e) {
              report("error", `保存失败：${errorMessage(e)}`);
            }
          }),
        );
      }
      const suggestions = doc.createElement("div");
      suggestions.className = "gl-sel-tags";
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
          const pill = makeBtn(name, `添加已有标签：${name}`, () => {
            const current = tags.value
              .split(/[,，]/)
              .map((t) => t.trim())
              .filter(Boolean);
            tags.value = [...new Set([...current, name])].join(", ");
          });
          pill.className = "gl-sel-tag";
          suggestions.append(pill);
        }
      };
      let annotate: HTMLButtonElement;
      let options: HTMLButtonElement;
      // 切换行后须把焦点留在浮条内以接收 Escape，仅键盘触发（detail 为 0）时显示焦点环。
      const focusAfter = (e: MouseEvent, target: HTMLElement | null) => {
        const focusOptions: FocusOptions & { focusVisible: boolean } = {
          preventScroll: true,
          focusVisible: e.detail === 0,
        };
        target?.focus(focusOptions);
      };
      const commands = {
        ask: () => host.runQuickAction(reader, "ask", sel, anchorRect(reader, wrap)),
        quote: () => host.runQuickAction(reader, "quote", sel, null),
        annotate: () => {
          more.hidden = true;
          toggleEditor();
          syncButtons();
        },
        // 原位切换，避免靠近视口下沿时二级菜单被原生弹窗裁掉。
        more: (e: MouseEvent) => {
          editor.hidden = true;
          bar.hidden = true;
          more.hidden = false;
          syncButtons();
          focusAfter(e, more.querySelector("button"));
        },
        back: (e: MouseEvent) => {
          more.hidden = true;
          bar.hidden = false;
          syncButtons();
          focusAfter(e, options);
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

  registerListener(
    "renderToolbar",
    (event: ZoteroReaderEventParams) => {
      if (host.panel)
        syncDockedToolbar(event.doc, event.reader, host.panel.doc, host.panel.isDockedOpen);
      event.append?.(buildToolbarButtons(event.doc, host, event.reader));
    },
    host.pluginID,
  );

  registerListener(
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

export function syncReaderToolbars(owner: Document, docked: boolean): void {
  for (const { reader, doc } of readerDocs()) {
    syncDockedToolbar(doc, reader, owner, docked);
  }
}

/** Remove our buttons from open readers (on shutdown, so no dead buttons remain). */
export function removeToolbarFromReaders(): void {
  unregisterListeners();
  for (const { doc } of readerDocs()) {
    removeDockedToolbarStyle(doc);
    doc.getElementById(SEL_POPUP_STYLE_ID)?.remove();
    for (const popup of doc.querySelectorAll(".gl-sel-wrap")) popup.remove();
    for (const el of Array.from(doc.querySelectorAll(`.${TOOLBAR_CLASS}`))) {
      const section = el.parentElement;
      el.remove();
      if (section?.classList?.contains("section") && !section.childElementCount) section.remove();
    }
  }
}
